package bootstrap

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/buildinfo"
	"infinite-canvas/backend/internal/conversation"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/desktopstorage"
	"infinite-canvas/backend/internal/eagle"
	canvasHandler "infinite-canvas/backend/internal/handler"
	"infinite-canvas/backend/internal/localapp"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/runtimeinfo"
	httptransport "infinite-canvas/backend/internal/transport/http"
	"infinite-canvas/backend/internal/workspace"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/agentops"
)

type Runtime struct {
	resources          resourceStack
	workspaceLock      *os.File
	lifecycleMu        sync.Mutex
	referenceStorageMu sync.Mutex
	browserSnapshotMu  sync.Mutex
	browserSnapshots   *desktopstorage.BrowserSnapshots
	cfg                Config
	db                 *gorm.DB
	service            *app.Service
	workers            *localapp.WorkerSession
	handler            http.Handler
	status             *systemStatus
	launchToken        string
	uiBootstrapToken   string
	assistantHost      *assistantruntime.Host
	workspaceID        string
	desktopBoundary    *desktopHTTPBoundary
	exportArtifacts    *exportArtifacts
	listener           net.Listener
	httpServer         *http.Server
	serveErr           chan error
	started            atomic.Bool
	closed             atomic.Bool
	closeOnce          sync.Once
	closeErr           error
}

func Open(ctx context.Context, raw Config) (*Runtime, error) {
	return open(ctx, raw, nil)
}

func open(ctx context.Context, raw Config, workspaceLock *os.File) (result *Runtime, openErr error) {
	var resources resourceStack
	defer func() {
		if openErr != nil {
			openErr = errors.Join(openErr, resources.close())
			if workspaceLock != nil {
				openErr = errors.Join(openErr, workspaceLock.Close())
			}
		}
	}()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	cfg, err := raw.resolve()
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(cfg.DataDir, 0o755); err != nil {
		return nil, err
	}
	if workspaceLock == nil {
		workspaceLock, err = runtimeinfo.LockWorkspace(cfg.DataDir)
		if err != nil {
			return nil, err
		}
	}
	db, err := database.Open(database.Config{
		DataDir: cfg.DataDir, RequireExisting: cfg.ExpectedWorkspaceID != "",
	})
	if err != nil {
		return nil, err
	}
	resources.add("关闭数据库", func() error {
		sqlDB, err := db.DB()
		if err != nil {
			return err
		}
		return sqlDB.Close()
	})
	if err := database.ConfigurePool(db); err != nil {
		return nil, err
	}
	repo := repository.New(db)
	if cfg.ExpectedWorkspaceID != "" {
		owner, err := workspace.NewService(repo).LocalWorkspaceOwner()
		if err != nil || owner.ID != cfg.ExpectedWorkspaceID {
			return nil, errors.New("迁移记录与数据库的工作区身份不一致，数据已保留")
		}
	}
	if cfg.AutoMigrate {
		err = database.MigrateLocalSchema(db)
	} else {
		err = database.RequireLocalSchema(db)
	}
	if err != nil {
		return nil, err
	}

	svc := app.NewLocal(repo, cfg.DataDir)
	resources.add("关闭业务服务", svc.Close)
	if err := initializeService(svc); err != nil {
		return nil, err
	}
	providerConfig, configErr := workspace.NewProviderConfig(cfg.DataDir)
	if configErr != nil {
		return nil, configErr
	}
	workers, err := localapp.NewWorkerSession(localapp.WorkerHooks{
		Start: svc.StartWorker, Drain: svc.BeginDrain,
		Stop: func(ctx context.Context) error {
			workerCtx, cancel := context.WithTimeout(ctx, cfg.ShutdownTimeout)
			defer cancel()
			return svc.StopWorker(workerCtx)
		},
		Recover: svc.RecoverPlaybackTranscodes,
	})
	if err != nil {
		return nil, err
	}

	owner, ownerErr := svc.LocalWorkspaceOwner()
	if ownerErr != nil {
		return nil, ownerErr
	}
	scope := workspace.Context{ID: owner.ID, DataDir: cfg.DataDir}

	uiBootstrapToken, err := httptransport.NewLaunchToken()
	if err != nil {
		return nil, err
	}
	launchToken := strings.TrimSpace(cfg.LaunchToken)
	if launchToken == "" {
		launchToken, err = httptransport.NewLaunchToken()
		if err != nil {
			return nil, err
		}
	}

	router := gin.New()
	router.Use(gin.LoggerWithFormatter(func(param gin.LogFormatterParams) string {
		return fmt.Sprintf("%s - [%s] \"%s %s\" %d %s %s\n", param.ClientIP, param.TimeStamp.Format(time.RFC3339), param.Method, param.Path, param.StatusCode, param.Latency, param.ErrorMessage)
	}), gin.Recovery())
	router.Use(canvasHandler.RequestCorrelationMiddleware())
	router.Use(desktopCORSMiddleware(cfg.DesktopOrigin))
	router.Use(canvasHandler.WorkspaceMiddleware(scope))
	// 本机可信凭据在组合根生成：owner 凭据与宿主凭据只在本机数据目录，0600。
	agentops.EnsureAgentCredentials(svc.DataDir())
	assistantOptions := assistantruntime.OptionsFromService(svc)
	assistantOptions.ResourceRoot = cfg.DesktopResourceRoot
	assistantHost := assistantruntime.New(assistantOptions)
	api := router.Group("/api")
	status := newSystemStatus(db, runtimeProbes{validate: svc.ValidateRuntime, activeTasks: svc.ActiveWorkerTasks})
	registerSystemStatusRoutes(api, status)
	if err := canvasHandler.RegisterDesktopCanvasAPIWithDependencies(api, svc, canvasHandler.RuntimeDependencies{
		RequestCoordinator: svc.RequestGate(),
		ProviderConfig:     providerConfig,
		Assets:             svc.ResourceService(),
		Projects:           svc.ProjectService(),
		Tasks:              svc.TaskService(),
		Generation:         svc.TaskService(),
		TaskWorkflows:      svc.TaskWorkflows(),
		AssistantHost:      assistantHost,
		Conversations:      conversation.New(conversation.NewStore(repo)),
		TextReplay:         svc.TextReplay(),
		Appearance:         svc.AppearanceDomain(),
		Diagnostics:        svc.DiagnosticsDomain(),
		Eagle:              eagle.New(),
		DesktopTrust:       desktopTrust(launchToken, uiBootstrapToken),
	}); err != nil {
		return nil, err
	}
	if cfg.DesktopOrigin == TauriWindowsDevOrigin {
		canvasHandler.RegisterCreationView(api, svc)
	}
	businessCatalog := canvasHandler.NewBusinessCatalog(router.Routes())
	canvasHandler.RegisterBusinessDiscovery(api, businessCatalog, svc)
	var artifacts *exportArtifacts
	if cfg.DesktopOrigin != "" {
		artifacts = newExportArtifacts()
		resources.add("清理临时导出文件", artifacts.close)
		api.POST("/desktop/export-artifacts", artifacts.upload)
		api.DELETE("/desktop/export-artifacts", artifacts.discard)
	}
	router.NoRoute(func(c *gin.Context) {
		c.JSON(http.StatusNotFound, gin.H{"code": http.StatusNotFound, "msg": "请求不存在"})
	})

	protected := httptransport.RequireLaunchToken(launchToken)(router)
	clients := agentops.NewClientRegistry(svc.DataDir())
	rootHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if tool, allowed := businessCatalog.Match(r.Method, r.URL.Path); allowed && isLoopbackRemote(r.RemoteAddr) {
			if reg, valid := clients.Lookup(r.Header.Get("X-vetra-Client"), strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))); valid {
				if reg.Mode == agentops.ClientReadOnly && !tool.ReadOnly {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusForbidden)
					_, _ = w.Write([]byte(`{"code":403,"reason":"read_only_client","msg":"此连接仅支持读取"}`))
					return
				}
				if r.Header.Get("X-vetra-Agent-Turn") != "" || r.Header.Get("X-vetra-Agent-Token") != "" || !canvasHandler.IsLocalBusinessRequest(r) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusForbidden)
					_, _ = w.Write([]byte(`{"code":403,"reason":"invalid_external_identity","msg":"外部调用不能使用助手身份"}`))
					return
				}
				router.ServeHTTP(w, canvasHandler.WithExternalBusinessPrincipal(r, reg.Mode == agentops.ClientReadOnly))
				return
			}
			if r.Header.Get("X-vetra-Client") == "" && agentops.OwnerTokenMatches(svc.DataDir(), strings.TrimSpace(r.Header.Get("X-vetra-Owner"))) && canvasHandler.IsLocalBusinessRequest(r) {
				if r.Header.Get("X-Desktop-Token") != launchToken {
					protected.ServeHTTP(w, r)
					return
				}
				router.ServeHTTP(w, canvasHandler.WithExternalBusinessPrincipal(r, false))
				return
			}
		}
		// External clients receive only their own capability token, never shell credentials.
		// Shared operations also accept registered local clients. Business handlers
		// above use the same mounted catalog for discovery and authorization.
		// Credential issuance and runtime administration retain desktop trust.
		if isOpsEntryPath(r) && isLoopbackRemote(r.RemoteAddr) {
			if _, ok := clients.Lookup(r.Header.Get("X-vetra-Client"), strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))); ok {
				router.ServeHTTP(w, r)
				return
			}
		}
		if r.Header.Get("X-vetra-Client") != "" {
			if r.Header.Get("X-Desktop-Token") != launchToken {
				protected.ServeHTTP(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"code":403,"reason":"external_business_forbidden","msg":"该接口不支持外部调用"}`))
			return
		}
		protected.ServeHTTP(w, r)
	})
	runtime := &Runtime{
		resources:        resources,
		workspaceLock:    workspaceLock,
		cfg:              cfg,
		db:               db,
		service:          svc,
		workers:          workers,
		handler:          rootHandler,
		status:           status,
		launchToken:      launchToken,
		uiBootstrapToken: uiBootstrapToken,
		assistantHost:    assistantHost,
		workspaceID:      owner.ID,
		exportArtifacts:  artifacts,
		serveErr:         make(chan error, 1),
	}
	if cfg.DesktopOrigin != "" {
		runtime.registerReferenceStorage(api)
		runtime.registerBrowserSnapshot(api)
	}
	runtime.browserSnapshots = desktopstorage.NewBrowserSnapshots(cfg.DataDir, owner.ID)
	return runtime, nil
}

func initializeService(svc *app.Service) error {
	if err := svc.ValidateRuntime(); err != nil {
		return err
	}
	initializers := []func() error{
		svc.EnsureDefaultPromptTemplates,
	}
	for _, initialize := range initializers {
		if err := initialize(); err != nil {
			return err
		}
	}
	return nil
}

func (r *Runtime) Handler() http.Handler { return r.handler }

func (r *Runtime) Start() error {
	if r == nil {
		return errors.New("运行时已关闭")
	}
	r.lifecycleMu.Lock()
	defer r.lifecycleMu.Unlock()
	if r.closed.Load() {
		return errors.New("运行时已关闭")
	}
	if !r.started.CompareAndSwap(false, true) {
		return nil
	}
	listener, err := net.Listen("tcp", r.cfg.ListenAddr)
	if err != nil {
		r.started.Store(false)
		return err
	}
	r.listener = listener
	root := r.handler
	if r.cfg.DesktopOrigin != "" {
		r.desktopBoundary = newDesktopHTTPBoundary(r.cfg.DesktopOrigin, listener.Addr().String(), root)
		root = r.desktopBoundary
	}
	r.httpServer = &http.Server{Handler: root, ReadHeaderTimeout: 10 * time.Second}
	r.workers.Start()
	// The assistant loads its operation catalog from this server before becoming
	// healthy. Accept requests before synchronously waiting for child readiness.
	go func() {
		err := r.httpServer.Serve(listener)
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			r.serveErr <- fmt.Errorf("HTTP 服务异常退出：%w", err)
		}
		close(r.serveErr)
	}()
	opsURL := "http://" + r.listener.Addr().String() + "/api"
	// 外部客户端通过运行时描述文件发现动态端口。
	if err := runtimeinfo.Write(r.cfg.DataDir, opsURL, buildinfo.Current().Version); err != nil {
		log.Printf("未能写入运行时地址（外部 Agent 需手动指定 VETRA_BASE_URL）：%v", err)
	}
	if r.assistantHost != nil {
		if err := r.assistantHost.Start(opsURL, r.launchToken); err != nil {
			log.Printf("内置创作助手宿主未启动（不影响应用启动）：%v", err)
		}
	}
	r.status.markStarted()
	return nil
}

func (r *Runtime) Ready() bool {
	return r != nil && r.started.Load() && !r.closed.Load() && r.status.snapshot(context.Background()).Ready
}

func (r *Runtime) BaseURL() string {
	if r == nil {
		return ""
	}
	r.lifecycleMu.Lock()
	defer r.lifecycleMu.Unlock()
	if r.listener == nil {
		return ""
	}
	return "http://" + r.listener.Addr().String() + "/api"
}

func (r *Runtime) LaunchToken() string {
	if r == nil {
		return ""
	}
	return r.launchToken
}

func (r *Runtime) UIBootstrapToken() string { return r.uiBootstrapToken }

func (r *Runtime) Errors() <-chan error {
	if r == nil {
		closed := make(chan error)
		close(closed)
		return closed
	}
	return r.serveErr
}

func (r *Runtime) PrepareStorageMigration(ctx context.Context) (func(), error) {
	return r.service.PrepareStorageMigration(ctx)
}

func (r *Runtime) Close(ctx context.Context) error {
	if r == nil {
		return nil
	}
	r.lifecycleMu.Lock()
	defer r.lifecycleMu.Unlock()
	return r.closeLocked(ctx)
}

// StorageMigrationWorkspace keeps a directory locked outside a running Runtime.
type StorageMigrationWorkspace struct {
	mu   sync.Mutex
	lock *os.File
	cfg  Config
}

func LockStorageMigrationTarget(raw Config) (*StorageMigrationWorkspace, error) {
	cfg, err := raw.resolve()
	if err != nil {
		return nil, err
	}
	lock, err := runtimeinfo.LockWorkspace(cfg.DataDir)
	if err != nil {
		return nil, err
	}
	return &StorageMigrationWorkspace{lock: lock, cfg: cfg}, nil
}

func (s *StorageMigrationWorkspace) takeLock() *os.File {
	s.mu.Lock()
	defer s.mu.Unlock()
	lock := s.lock
	s.lock = nil
	return lock
}

func (s *StorageMigrationWorkspace) Close() error {
	if lock := s.takeLock(); lock != nil {
		return lock.Close()
	}
	return nil
}

// Open hands the existing lock to the new Runtime without releasing it first.
func (s *StorageMigrationWorkspace) Open(ctx context.Context) (*Runtime, error) {
	lock := s.takeLock()
	if lock == nil {
		return nil, errors.New("迁移操作已移交或释放工作区锁")
	}
	return open(ctx, s.cfg, lock)
}

// CloseForStorageMigration hands off the lock once the database and writers close.
func (r *Runtime) CloseForStorageMigration(ctx context.Context) (*StorageMigrationWorkspace, error) {
	r.lifecycleMu.Lock()
	defer r.lifecycleMu.Unlock()
	if r.closed.Load() || r.workspaceLock == nil {
		return nil, errors.New("工作区未持有迁移所需的锁")
	}
	lock := r.workspaceLock
	r.workspaceLock = nil
	if err := r.closeLocked(ctx); err != nil {
		return nil, errors.Join(err, lock.Close())
	}
	cfg := r.cfg
	cfg.ExpectedWorkspaceID = r.workspaceID
	return &StorageMigrationWorkspace{lock: lock, cfg: cfg}, nil
}

func (r *Runtime) closeLocked(ctx context.Context) error {
	r.closeOnce.Do(func() {
		r.closed.Store(true)
		r.status.beginDrain()
		if r.desktopBoundary != nil {
			r.desktopBoundary.drain()
		}
		r.workers.BeginDrain()
		var failures []error
		// 干净退出先撤掉运行时地址：留着会让下一次发现连到一个已经不在的端口。
		if err := runtimeinfo.Remove(r.cfg.DataDir); err != nil {
			failures = append(failures, fmt.Errorf("清理运行时地址：%w", err))
		}
		if r.httpServer != nil {
			httpCtx, cancel := context.WithTimeout(ctx, min(30*time.Second, r.cfg.ShutdownTimeout))
			if err := r.httpServer.Shutdown(httpCtx); err != nil {
				_ = r.httpServer.Close()
				failures = append(failures, fmt.Errorf("关闭 HTTP 服务：%w", err))
			}
			cancel()
		}
		if err := r.workers.Stop(ctx); err != nil {
			failures = append(failures, fmt.Errorf("等待后台任务退出：%w", err))
		}
		// 本进程启动的内置宿主子进程必须跟着一起退出：否则后端重启后旧宿主会占着端口，
		// 让状态查询显示「可用」但其实是上一个进程的实例。只清理本进程启动过的 PID。
		if r.assistantHost != nil {
			if err := r.assistantHost.StopContext(ctx); err != nil {
				failures = append(failures, err)
			}
		}
		failures = append(failures, r.resources.close())
		if r.workspaceLock != nil {
			failures = append(failures, r.workspaceLock.Close())
			r.workspaceLock = nil
		}
		r.closeErr = errors.Join(failures...)
	})
	return r.closeErr
}

func desktopCORSMiddleware(desktopOrigin string) gin.HandlerFunc {
	return func(c *gin.Context) {
		origin := strings.TrimSpace(c.GetHeader("Origin"))
		if desktopOrigin != "" && origin == desktopOrigin {
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Access-Control-Allow-Credentials", "true")
			c.Header("Vary", "Origin, Access-Control-Request-Method, Access-Control-Request-Headers")
		}
		c.Header("Access-Control-Allow-Headers", "Accept, Authorization, Content-Type, X-Desktop-Token, X-vetra-UI-Bootstrap, X-vetra-Ui-Session, X-Canvas-Trace-ID, X-Idempotency-Key, X-Canvas-Scene, X-Canvas-Channel-ID, X-Canvas-Upstream-URL, X-Canvas-Upstream-Format, X-Canvas-Upstream-Base-URL, X-Canvas-Upstream-Headers")
		c.Header("Access-Control-Expose-Headers", "X-Request-ID, X-Canvas-Trace-ID, X-Diagnostic-Bundle-ID, X-Diagnostic-Schema-Version, X-vetra-Turn-Admission, X-vetra-Turn-Id")
		c.Header("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS")
		if strings.HasSuffix(c.Request.URL.Path, "/playback-stream") {
			c.Header("Access-Control-Allow-Headers", "X-Desktop-Token, X-vetra-UI-Bootstrap, Range, If-Range")
			c.Header("Access-Control-Expose-Headers", "ETag, Accept-Ranges, Content-Range")
		}
		if c.Request.URL.Path == "/api/desktop/export-artifacts" {
			c.Header("Access-Control-Allow-Headers", "Content-Type, X-Desktop-Token, X-vetra-UI-Bootstrap, X-Canvas-Trace-ID, X-Vetra-Export-Artifact")
		}
		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}

// isOpsEntryPath 只认操作层的两个入口：GET /api/ops 与 POST /api/ops/<op>。
// /api/ops/clients 是凭据签发，不在豁免范围；带子路径的形态也一律不算。
func isOpsEntryPath(r *http.Request) bool {
	path := r.URL.Path
	if r.Method == http.MethodGet && path == "/api/ops" {
		return true
	}
	if r.Method != http.MethodPost || !strings.HasPrefix(path, "/api/ops/") {
		return false
	}
	op := strings.TrimPrefix(path, "/api/ops/")
	return op != "" && op != "clients" && !strings.Contains(op, "/")
}

// isLoopbackRemote 保证豁免只对本机连接生效。
func isLoopbackRemote(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	parsed := net.ParseIP(strings.Trim(host, "[]"))
	return parsed != nil && parsed.IsLoopback()
}

// desktopTrust requires both the process launch token and the private UI bootstrap token.
func desktopTrust(launchToken, uiToken string) func(*http.Request) bool {
	want := []byte(strings.TrimSpace(launchToken))
	if len(want) == 0 {
		return nil
	}
	return func(r *http.Request) bool {
		got := []byte(r.Header.Get(httptransport.LaunchTokenHeader))
		ui := []byte(r.Header.Get("X-vetra-UI-Bootstrap"))
		return len(got) == len(want) && subtle.ConstantTimeCompare(got, want) == 1 && len(uiToken) > 0 && subtle.ConstantTimeCompare(ui, []byte(uiToken)) == 1
	}
}
