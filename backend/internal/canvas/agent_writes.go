package canvas

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"infinite-canvas/backend/internal/canvas/capability"
	"infinite-canvas/backend/internal/canvasdocument"
	"infinite-canvas/backend/internal/kernel"
)

// 内置 Agent 与外部入口（CLI/MCP）的写入统一走这里：
// 规格来自真实 capability，revision 前置条件由仓储原子谓词裁决，调用方不自行拼文档形状。

// NodeDraft 是创建节点所需的最小输入；尺寸与 metadata 由 capability 描述符决定。
// Position 是节点左上角的画布坐标；留空时按整批节点的实际尺寸就近排布。
type NodeDraft struct {
	Title            string
	Type             string
	Prompt           string
	Size             string
	Position         *NodePosition
	ReferenceNodeIDs []string
}

// NodePosition 是画布坐标（节点左上角），与文档里 node.position 同一含义。
type NodePosition struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// CreatedNode 是创建成功后由领域返回的节点身份。
// 调用方必须用它继续工作（连线、后续修改、变更摘要）：标题是用户内容，不是身份，
// 用标题回找会在标题带空白/重名/被并发改写时丢结果。
// 位置和尺寸是实际落点，调用方据此如实描述节点在哪，不能凭请求推断。
type CreatedNode struct {
	ID             string       `json:"id"`
	Title          string       `json:"title"`
	Type           string       `json:"type"`
	Position       NodePosition `json:"position"`
	Width          float64      `json:"width"`
	Height         float64      `json:"height"`
	CreatedEdgeIDs []string     `json:"-"`
}

// validNodeCoordinate 与 canvas.node.move 的坐标校验一致：有限且不超出画布可表示范围。
func validNodeCoordinate(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0) && math.Abs(value) <= 1e7
}

// normalizeNodeTitle 是节点标题唯一的规范化入口：校验、去重、重名判定都只看它。
// 文档里保存的仍是调用方给出的原标题（领域不改写用户内容）。
func normalizeNodeTitle(title string) string {
	return strings.TrimSpace(title)
}

var canvasCapabilityRegistry = capability.BuiltinRegistry()

// CreatableAgentNodeTypes lists the types available through NodeDraft.
func CreatableAgentNodeTypes() []string {
	var types []string
	for _, descriptor := range canvasCapabilityRegistry.List() {
		if canvasdocument.ValidateNodeCreation(descriptor.Type, descriptor.Metadata("")) == nil {
			types = append(types, descriptor.Type)
		}
	}
	return types
}

func canvasDocNodes(doc map[string]any) []any {
	if nodes, ok := doc["nodes"].([]any); ok {
		return nodes
	}
	return []any{}
}

func findCanvasNode(doc map[string]any, nodeID string) map[string]any {
	for _, rawNode := range canvasDocNodes(doc) {
		node, ok := rawNode.(map[string]any)
		if !ok {
			continue
		}
		if id, _ := node["id"].(string); id == nodeID {
			return node
		}
	}
	return nil
}

func canvasNodeType(node map[string]any) string {
	if node == nil {
		return "text"
	}
	if kind, _ := node["type"].(string); strings.TrimSpace(kind) != "" {
		return kind
	}
	return "text"
}

func newCanvasNodeID() string {
	buf := make([]byte, 5)
	if _, err := rand.Read(buf); err != nil {
		return "node-" + strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return "node-" + strconv.FormatInt(time.Now().UnixNano(), 36) + "-" + hex.EncodeToString(buf)
}

// loadCanvasDoc 读取画布文档（走本服务绑定的事务/连接）。
func (s *Service) loadCanvasDoc(userID, canvasID string) (map[string]any, error) {
	raw, err := s.UserCanvasProject(userID, canvasID)
	if err != nil {
		return nil, err
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	return doc, nil
}

// saveCanvasDocWithRevision 用调用方观察到的 revision 保存：唯一裁决者是仓储原子谓词。
func (s *Service) saveCanvasDocWithRevision(userID, canvasID string, doc map[string]any, expectedRevision int64) (UserDataSummary, error) {
	doc["id"] = canvasID
	doc["revision"] = expectedRevision
	encoded, err := json.Marshal(doc)
	if err != nil {
		return UserDataSummary{}, err
	}
	return s.UpsertUserCanvasProject(userID, encoded)
}

func requireExpectedRevision(expectedRevision int64) error {
	if expectedRevision <= 0 {
		return kernel.NewAppError(http.StatusBadRequest, "写操作必须带上读取时的 expectedRevision")
	}
	return nil
}

// CreateUserCanvasNodes 整批校验后一次写入；节点规格来自 capability 描述符。
// 返回值带上每个新节点的 id/标题/类型，调用方不需要（也不允许）用标题回找。
func (s *Service) CreateUserCanvasNodes(userID, canvasID string, drafts []NodeDraft, expectedRevision int64, placement NodePlacement) (UserDataSummary, []CreatedNode, error) {
	if err := requireExpectedRevision(expectedRevision); err != nil {
		return UserDataSummary{}, nil, err
	}
	if len(drafts) == 0 {
		return UserDataSummary{}, nil, kernel.NewAppError(http.StatusBadRequest, "至少需要一个节点")
	}
	doc, err := s.loadCanvasDoc(userID, canvasID)
	if err != nil {
		return UserDataSummary{}, nil, err
	}
	nodes := canvasDocNodes(doc)
	existingTitles := map[string]bool{}
	for _, rawNode := range nodes {
		if node, ok := rawNode.(map[string]any); ok {
			if title, _ := node["title"].(string); title != "" {
				existingTitles[normalizeNodeTitle(title)] = true
			}
		}
	}
	seen := map[string]bool{}
	for _, draft := range drafts {
		title := normalizeNodeTitle(draft.Title)
		if title == "" {
			return UserDataSummary{}, nil, kernel.NewAppError(http.StatusBadRequest, "每个节点都需要标题")
		}
		if seen[title] || existingTitles[title] {
			err := kernel.NewAppError(http.StatusConflict, "标题已存在: "+title)
			if seen[title] {
				err = kernel.BadAuthRequest("同一批次内标题重复: " + title)
			}
			err.Reason = "duplicate_node_title"
			return UserDataSummary{}, nil, err
		}
		seen[title] = true
		if _, ok := canvasCapabilityRegistry.Resolve(draft.Type); !ok {
			return UserDataSummary{}, nil, kernel.NewAppError(http.StatusBadRequest,
				"不支持的节点类型: "+draft.Type+"（可用: "+strings.Join(CreatableAgentNodeTypes(), "|")+"）")
		}
		if draft.Position != nil && (!validNodeCoordinate(draft.Position.X) || !validNodeCoordinate(draft.Position.Y)) {
			return UserDataSummary{}, nil, kernel.NewAppError(http.StatusBadRequest, "position.x 和 position.y 必须是有效坐标: "+title)
		}
	}
	created := make([]CreatedNode, len(drafts))
	metadata := make([]map[string]any, len(drafts))
	automatic := make([]*CreatedNode, 0, len(drafts))
	obstacles := layoutObstacles(nodes, nil)
	for i, draft := range drafts {
		descriptor, _ := canvasCapabilityRegistry.Resolve(draft.Type)
		item := &created[i]
		*item = CreatedNode{ID: newCanvasNodeID(), Title: draft.Title, Type: draft.Type, Width: descriptor.DefaultWidth, Height: descriptor.DefaultHeight}
		metadata[i] = descriptor.Metadata(draft.Prompt)
		if strings.TrimSpace(draft.Prompt) != "" {
			metadata[i]["prompt"] = draft.Prompt
		}
		if draft.Size != "" {
			w, h, ok := mediaFrameForRatio(draft.Size)
			if !ok || (draft.Type != "image" && draft.Type != "video") {
				return UserDataSummary{}, nil, kernel.BadAuthRequest("请为图片或视频填写有效的宽高比")
			}
			item.Width, item.Height = w, h
			metadata[i]["size"] = draft.Size
		}
		if err := canvasdocument.ValidateNodeCreation(draft.Type, metadata[i]); err != nil {
			return UserDataSummary{}, nil, err
		}
		if draft.Position != nil {
			item.Position = *draft.Position
			obstacles = append(obstacles, layoutItem{id: item.ID, x: item.Position.X, y: item.Position.Y, width: item.Width, height: item.Height})
		} else {
			automatic = append(automatic, item)
		}
	}
	if len(automatic) > 0 {
		if _, err := placeNewNodes(automatic, obstacles, placement, false); err != nil {
			return UserDataSummary{}, nil, err
		}
	}
	for i, item := range created {
		nodes = append(nodes, map[string]any{
			"id": item.ID, "type": item.Type, "title": item.Title,
			"position": item.Position, "width": item.Width, "height": item.Height, "metadata": metadata[i],
		})
	}
	doc["nodes"] = nodes
	for i, draft := range drafts {
		for _, source := range draft.ReferenceNodeIDs {
			edgeID, err := AppendReferenceConnection(doc, source, created[i].ID)
			if err != nil {
				return UserDataSummary{}, nil, err
			}
			if edgeID != "" {
				created[i].CreatedEdgeIDs = append(created[i].CreatedEdgeIDs, edgeID)
			}
		}
	}
	summary, err := s.saveCanvasDocWithRevision(userID, canvasID, doc, expectedRevision)
	if err != nil {
		return UserDataSummary{}, nil, err
	}
	return summary, created, nil
}

// UpdateUserCanvasNodeFields 局部更新：只覆盖 patch 给出的字段，其余数据逐字保留。
//
// 字段落点由能力描述符决定，操作层不再自造映射：生成类节点声明 content ->
// metadata.composerContent（画布编辑器读的正是这个字段），文本类节点声明
// content -> metadata.content。曾经直接写 metadata.content 会把生成节点的
// 媒体结果槽位当成提示词覆盖掉，而写出的值编辑器又看不到。
//
// 两条硬约束：
//  1. title 是所有节点类型通用的「名称」字段，不依赖描述符是否声明 PatchFields，
//     否则 script/frame 这类没有字段表的结构节点会出现「改名成功但没改」。
//  2. 描述符没有声明的字段必须明确拒绝并整批不写：静默忽略却推进 revision、
//     历史和幂等记录，会让调用方以为写入生效。
func (s *Service) UpdateUserCanvasNodeFields(userID, canvasID, nodeID string, patch map[string]any, expectedRevision int64) (UserDataSummary, error) {
	if err := requireExpectedRevision(expectedRevision); err != nil {
		return UserDataSummary{}, err
	}
	if len(patch) == 0 {
		return UserDataSummary{}, kernel.NewAppError(http.StatusBadRequest, "patch 至少要有一个字段")
	}
	doc, err := s.loadCanvasDoc(userID, canvasID)
	if err != nil {
		return UserDataSummary{}, err
	}
	node := findCanvasNode(doc, nodeID)
	if err := ApplyNodeFields(node, nodeID, patch); err != nil {
		return UserDataSummary{}, err
	}
	return s.saveCanvasDocWithRevision(userID, canvasID, doc, expectedRevision)
}

// ApplyNodeFields applies the same editor rules to a private single or batch document.
func ApplyNodeFields(node map[string]any, nodeID string, patch map[string]any) error {
	if node == nil {
		return kernel.NewAppError(http.StatusNotFound, "目标节点不存在: "+nodeID)
	}
	nodeType := canvasNodeType(node)
	descriptor, hasDescriptor := canvasCapabilityRegistry.Resolve(nodeType)
	label := canvasCapabilityRegistry.LabelFor(nodeType)
	// metadata 必须先绑定到节点上：ApplyPatch 写的是 node["metadata"]，
	// 若之后再拿一个新建的空 map 覆盖，没有 metadata 的历史节点会丢掉这次修改。
	metadata, _ := node["metadata"].(map[string]any)
	if metadata == nil {
		metadata = map[string]any{}
	}
	node["metadata"] = metadata
	if metadata["locked"] == true {
		return lockedNodeError()
	}
	if metadata["workflowKind"] == "character" && patch["content"] != nil {
		return unsupportedNodeField("角色卡", nodeType, "content")
	}

	if title, present := patch["title"]; present {
		text, isString := title.(string)
		if !isString {
			return kernel.NewAppError(http.StatusBadRequest, "title 必须是字符串")
		}
		node["title"] = text
		if metadata["workflowKind"] == "character" && metadata["characterAssetId"] == nil {
			definition, _ := metadata["characterDefinition"].(map[string]any)
			metadata["content"] = CharacterPrompt(text, definition)
		}
	}

	declared := map[string]any{}
	for key, value := range patch {
		switch key {
		case "title":
			continue // 已按通用字段处理
		case "prompt":
			// prompt 是生成结果字段（已提交提示词），不在可编辑字段表里：
			// 保留直接写入语义，避免既有 CLI/MCP 入口失效。
			text, isString := value.(string)
			if !isString {
				return kernel.NewAppError(http.StatusBadRequest, "prompt 必须是字符串")
			}
			metadata["prompt"] = text
		case "content":
			if hasDescriptor {
				if _, ok := descriptor.PatchFields[key]; ok {
					declared[key] = value
					continue
				}
				return unsupportedNodeField(label, nodeType, key)
			}
			// 未知类型没有描述符可用：沿用最小直写行为。
			text, isString := value.(string)
			if !isString {
				return kernel.NewAppError(http.StatusBadRequest, "content 必须是字符串")
			}
			metadata["content"] = text
		default:
			if !hasDescriptor {
				return unsupportedNodeField(label, nodeType, key)
			}
			if _, ok := descriptor.PatchFields[key]; ok {
				declared[key] = value
				continue
			}
			return unsupportedNodeField(label, nodeType, key)
		}
	}
	if len(declared) > 0 {
		oldContent, hasContent := metadata["content"].(string)
		oldPrompt, hasPrompt := metadata["prompt"].(string)
		if err := descriptor.ApplyPatch(node, declared); err != nil {
			return kernel.NewAppError(http.StatusBadRequest, err.Error())
		}
		if nodeType == "markdown" && declared["content"] != nil && patch["prompt"] == nil && hasContent && hasPrompt && oldPrompt == oldContent {
			metadata["prompt"] = metadata["content"]
		}
		// ApplyPatch 只写声明过的路径（形如 metadata.xxx），不会替换整个 metadata 对象；
		// 这里把同一个 map 回写一次，保证节点上挂的就是刚改过的那个。
		node["metadata"] = metadata
		if size, ok := declared["size"].(string); ok {
			resizeEmptyMediaFrame(node, nodeType, size)
		}
	}
	return nil
}

var mediaRatioPattern = regexp.MustCompile(`(?i)^(\d+(?:\.\d+)?)\s*[x×:]\s*(\d+(?:\.\d+)?)`)

// resizeEmptyMediaFrame 让空的图片/视频占位框随目标比例改尺寸并保持中心，
// 与画布编辑器里改比例一致（web applyNodeConfigPatch）；已有成品、自由拉伸或锁定的节点不动。
func resizeEmptyMediaFrame(node map[string]any, nodeType string, size string) {
	if nodeType != "image" && nodeType != "video" {
		return
	}
	metadata, _ := node["metadata"].(map[string]any)
	if content, _ := metadata["content"].(string); strings.TrimSpace(content) != "" {
		return
	}
	if metadata["freeResize"] == true || metadata["manualSize"] == true || metadata["locked"] == true {
		return
	}
	width, height, ok := mediaFrameForRatio(size)
	if !ok {
		return
	}
	oldWidth, _ := node["width"].(float64)
	oldHeight, _ := node["height"].(float64)
	if oldWidth <= 0 {
		oldWidth = width
	}
	if oldHeight <= 0 {
		oldHeight = height
	}
	position, _ := node["position"].(map[string]any)
	x, _ := position["x"].(float64)
	y, _ := position["y"].(float64)
	node["position"] = map[string]any{"x": x + oldWidth/2 - width/2, "y": y + oldHeight/2 - height/2}
	node["width"], node["height"] = width, height
}

// mediaFrameForRatio 与前端 nodeSizeFromRatio 同一规则（web/src/lib/canvas/canvas-node-size.ts）：
func mediaFrameForRatio(size string) (float64, float64, bool) {
	raw := strings.TrimSpace(size)
	if raw == "" || strings.EqualFold(raw, "auto") {
		return 0, 0, false
	}
	var width, height float64
	if match := mediaRatioPattern.FindStringSubmatch(raw); match != nil {
		width, _ = strconv.ParseFloat(match[1], 64)
		height, _ = strconv.ParseFloat(match[2], 64)
	} else {
		for _, named := range []struct {
			keys          []string
			width, height float64
		}{
			{[]string{"竖", "portrait", "9:16"}, 9, 16},
			{[]string{"横", "landscape", "16:9"}, 16, 9},
			{[]string{"1:1", "square"}, 1, 1},
			{[]string{"3:4"}, 3, 4},
			{[]string{"4:3"}, 4, 3},
			{[]string{"2:3"}, 2, 3},
			{[]string{"3:2"}, 3, 2},
		} {
			if slices.ContainsFunc(named.keys, func(key string) bool { return strings.Contains(raw, key) }) {
				width, height = named.width, named.height
				break
			}
		}
	}
	if !(width > 0 && height > 0) || math.IsInf(width, 0) || math.IsInf(height, 0) {
		return 0, 0, false
	}
	ratio := width / height
	if ratio < 0.25 || ratio > 4 {
		return 0, 0, false
	}
	w, h := fitMediaNodeSize(width, height)
	return w, h, true
}

func fitMediaNodeSize(width, height float64) (float64, float64) {
	base, _ := canvasCapabilityRegistry.Resolve("image")
	ratio := width / height
	w := min(base.DefaultWidth, base.DefaultWidth*ratio, math.Sqrt(base.DefaultWidth*base.DefaultHeight*ratio))
	return w, w / ratio
}

// unsupportedNodeField 是「该节点类型没有这个可编辑字段」的结构化错误：
// 机器可读 reason 为 unsupported_field，调用方据此换字段或换节点。
func unsupportedNodeField(label, nodeType, field string) error {
	return &kernel.AppError{
		Status:  http.StatusBadRequest,
		Code:    http.StatusBadRequest,
		Reason:  kernel.ReasonUnsupportedField,
		Message: fmt.Sprintf("%s 节点不支持更新字段 %s", label, field),
	}
}

// ConnectUserCanvasNodesAtRevision 连线：按来源描述符的连接策略校验；重复连线幂等返回既有摘要。
func (s *Service) ConnectUserCanvasNodesAtRevision(userID, canvasID, fromNodeID, toNodeID string, expectedRevision int64) (UserDataSummary, error) {
	if err := requireExpectedRevision(expectedRevision); err != nil {
		return UserDataSummary{}, err
	}
	doc, err := s.loadCanvasDoc(userID, canvasID)
	if err != nil {
		return UserDataSummary{}, err
	}
	edgeID, err := AppendReferenceConnection(doc, fromNodeID, toNodeID)
	if err != nil {
		return UserDataSummary{}, err
	}
	if edgeID != "" {
		return s.saveCanvasDocWithRevision(userID, canvasID, doc, expectedRevision)
	}
	summary, err := s.canvasSummary(userID, canvasID)
	if err != nil {
		return UserDataSummary{}, err
	}
	if summary.Revision != expectedRevision {
		return UserDataSummary{}, kernel.NewAppError(http.StatusConflict, "画布已更新，请重新读取后再连接")
	}
	return summary, nil
}

// AppendReferenceConnection returns an empty ID for an existing edge.
func AppendReferenceConnection(doc map[string]any, fromNodeID, toNodeID string) (string, error) {
	if fromNodeID == "" || toNodeID == "" || fromNodeID == toNodeID {
		return "", kernel.BadAuthRequest("连线需要两个不同的节点")
	}
	fromNode := findCanvasNode(doc, fromNodeID)
	if fromNode == nil {
		return "", kernel.NewAppError(http.StatusNotFound, "起点节点不存在: "+fromNodeID)
	}
	toNode := findCanvasNode(doc, toNodeID)
	if toNode == nil {
		return "", kernel.NewAppError(http.StatusNotFound, "终点节点不存在: "+toNodeID)
	}
	// 方向判定交给共享能力校验：来源可作输入、目标可接收、类型被目标放行。
	if err := canvasCapabilityRegistry.ValidateReferenceConnection(canvasNodeType(fromNode), canvasNodeType(toNode)); err != nil {
		return "", kernel.NewAppError(http.StatusBadRequest, err.Error())
	}
	connections, _ := doc["connections"].([]any)
	for _, rawEdge := range connections {
		edge, ok := rawEdge.(map[string]any)
		if !ok {
			continue
		}
		from, _ := edge["fromNodeId"].(string)
		to, _ := edge["toNodeId"].(string)
		if from == fromNodeID && to == toNodeID {
			return "", nil
		}
	}
	if maxInputs := canvasCapabilityRegistry.MaxReferenceInputCount(canvasNodeType(toNode)); maxInputs > 0 {
		inputs := map[string]bool{}
		for _, rawEdge := range connections {
			edge, ok := rawEdge.(map[string]any)
			if !ok {
				continue
			}
			if target, _ := edge["toNodeId"].(string); target == toNodeID {
				source, _ := edge["fromNodeId"].(string)
				inputs[source] = true
			}
		}
		inputs[fromNodeID] = true
		if len(inputs) > maxInputs {
			label := canvasCapabilityRegistry.LabelFor(canvasNodeType(toNode))
			return "", kernel.NewAppError(http.StatusBadRequest,
				label+"最多连接 "+strconv.Itoa(maxInputs)+" 个输入")
		}
	}
	id := "edge-" + newCanvasNodeID()
	doc["connections"] = append(connections, map[string]any{
		"id": id, "fromNodeId": fromNodeID, "toNodeId": toNodeID,
	})
	return id, nil
}

// canvasSummary 取回指定画布摘要（幂等情形返回既有状态）。
func (s *Service) canvasSummary(userID, canvasID string) (UserDataSummary, error) {
	summaries, err := s.UserCanvasProjectSummaries(userID)
	if err != nil {
		return UserDataSummary{}, err
	}
	for _, summary := range summaries {
		if summary.ID == canvasID {
			return summary, nil
		}
	}
	return UserDataSummary{}, kernel.NewAppError(http.StatusNotFound, "画布不存在: "+canvasID)
}
