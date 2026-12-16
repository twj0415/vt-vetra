import { mediaGeneratorMetadata } from "@/lib/canvas/canvas-node-semantics";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

/**
 * 图片节点的一键预设：在右侧建一个连好原图的生成节点，提示词预先填好，打开面板后由用户确认或补充再生成。
 * 提示词沿用参考项目验证过的英文版本（模型对结构化英文约束更稳定），输出说明文字要求为简体中文。
 */
export type ImagePresetToolId =
    | "cinematicLight"
    | "projectionBefore"
    | "projectionAfter"
    | "shortStoryboard"
    | "blockingStoryboard"
    | "multiCameraGrid"
    | "storyPitchGrid"
    | "storyboard25Grid"
    | "characterFourView"
    | "characterThreeView"
    | "characterFaceThreeView"
    | "characterExpressions"
    | "characterWardrobe"
    | "productPoster"
    | "productDetails"
    | "dayAndNight"
    | "fourSeasons"
    | "productThreeView";

export type ImagePresetTool = { id: ImagePresetToolId; label: string; description: string; prompt: string; ratio?: "16:9" | "3:2" };

const KEEP_CANVAS = [
    "- Preserve the source image aspect ratio, canvas dimensions, and orientation exactly.",
    "- Fill the whole existing canvas; do not add black bars, borders, or letterboxing.",
];

const projection = (direction: "before" | "after", seconds: number) =>
    [
        `Create a ${direction === "before" ? "past" : "future"} keyframe from the source image, as if this is a frame ${seconds} seconds ${direction === "before" ? "before" : "later"} in the same video.`,
        "Output requirements:",
        "- Preserve character identity, costume, environment, art style, and story continuity.",
        ...KEEP_CANVAS,
        "- Do not make a near-duplicate or simple retouch of the source image.",
        `- Create a clear ${direction === "before" ? "earlier setup" : "time jump"}: the subject must be in a different action phase, body pose, walking position, hand position, gaze, and object placement.`,
        `- Within the same frame size, use plausible camera pan, tilt, push, pull, or subject relocation to make the ${direction === "before" ? "earlier moment" : "temporal change"} obvious.`,
        `- Allow doors, props, cloth, hair, shadows, and nearby environment details to change according to the ${direction === "before" ? "preceding " : ""}action, while keeping spatial continuity coherent.`,
        "- The projected moment should feel like a real adjacent video frame, not a retouched still.",
        "- Final output must be one single frame with no collage, UI, watermark, or text.",
    ].join("\n");

const SAME_RATIO_CELLS = ["- Each cell must preserve the source image aspect ratio and orientation.", "- Do not crop each frame into a different ratio."];
const FULL_SHEET = "- Fill the whole output canvas; do not add black bars, letterboxing, UI, or watermark.";

export const IMAGE_PRESET_TOOLS: Record<ImagePresetToolId, ImagePresetTool> = {
    characterExpressions: {
        id: "characterExpressions", label: "角色表情表", ratio: "3:2",
        description: "同一角色的平静、喜悦、悲伤、惊讶、愤怒和疑惑",
        prompt: "Create a 3-column, 2-row expression sheet of the same character: neutral, joyful, sad, surprised, angry, puzzled. Match the face, hair, clothing, eye line, framing and lighting across all six headshots. Use a plain backdrop and no captions.",
    },
    characterWardrobe: {
        id: "characterWardrobe", label: "角色换装", ratio: "16:9",
        description: "同一角色并排展示休闲、正式和户外三套造型",
        prompt: "Show three full-body wardrobe variations of the same character side by side: casual, formal and outdoor. Preserve facial identity, proportions, hair, pose and illustration style. Use equal scale, consistent light and a clean neutral background without text.",
    },
    productPoster: {
        id: "productPoster", label: "产品海报",
        description: "保留产品外观与标识，为海报文案留出空间",
        prompt: "Create a single studio campaign photograph of the reference product. Preserve its actual shape, materials, colors, packaging and original markings. Place it on the right with a grounded contact shadow. Leave clean negative space on the left for copy. Do not invent text, logos or claims.",
    },
    productDetails: {
        id: "productDetails", label: "材质特写",
        description: "放大可见的纹理和工艺细节，突出真实质感",
        prompt: "Create a single macro photograph of a distinctive visible detail of the source product. Show the surface texture and craftsmanship with grazing light and shallow depth of field. Preserve the original materials, finish, colors and geometry. Use only features visible in the source.",
    },
    dayAndNight: {
        id: "dayAndNight", label: "场景昼夜", ratio: "16:9",
        description: "同一地点、同一机位，左右对照日景与夜景",
        prompt: "Make a two-panel diptych showing the source location in daylight on the left and at night on the right. Lock framing, perspective, architecture and object positions. Adapt practical lights, shadows and reflections to each time. Keep the source art style. No labels.",
    },
    fourSeasons: {
        id: "fourSeasons", label: "四季变化",
        description: "固定场景构图，以四宫格展示春夏秋冬",
        prompt: "Create a 2x2 sheet of the same location in spring, summer, autumn and winter in reading order. Preserve the viewpoint, landmarks, scale and style across all panels. Vary foliage, weather, ground cover and natural light consistently with local seasons. No labels.",
    },
    cinematicLight: {
        id: "cinematicLight",
        label: "电影级光影",
        description: "优化光线层次、阴影和氛围，构图与人物不变",
        prompt: [
            "Cinematically refine the source image lighting.",
            "Output requirements:",
            "- Improve light hierarchy, shadow structure, exposure balance, and atmosphere.",
            ...KEEP_CANVAS,
            "- Keep the same scene, same characters, and same camera framing.",
            "- Do not turn the image into a different composition.",
            "- Final output must remain a single frame with no collage, UI, watermark, or text.",
        ].join("\n"),
    },
    projectionBefore: { id: "projectionBefore", label: "推演 5 秒前", description: "推演这一刻之前的画面，人物和场景保持一致", prompt: projection("before", 5) },
    projectionAfter: { id: "projectionAfter", label: "推演 3 秒后", description: "推演这一刻之后的画面，人物和场景保持一致", prompt: projection("after", 3) },
    shortStoryboard: {
        id: "shortStoryboard",
        ratio: "16:9",
        label: "故事板",
        description: "4–8 格连续分镜，每格写明时长、景别和运镜",
        prompt: [
            "Create ONE finished storyboard image for a short scene, containing 4–8 sequential shots. This is a narrative sequence with changing actions, not a character reference sheet, a collection of unrelated camera angles, or a 25-panel grid.",
            "Story and timing:",
            "- Use the user's story and requirements as the source of events. Target a 10–15 second scene, defaulting to 15 seconds. Default to exactly six shots; honor a requested shot count within 4–8.",
            "- Plan a readable setup, a trigger, action progression, and a direct consequence. For each shot decide its number, time range, shot scale, camera movement, visible action, and emotional beat. Time ranges are contiguous, start at 0, and sum to the target duration.",
            "- If the brief is too long, compress it to one core event while preserving the protagonist, goal, obstacle, turning point, and outcome.",
            "- Each panel depicts one clear key moment. Actions progress in causal order. Vary shot scale deliberately: wide framing to establish space, medium shots for conflict, close-ups or inserts for emotional turns and key props. Do not repeat near-identical panels.",
            "Reference handling and continuity:",
            "- Treat the source image as the identity, wardrobe, location, and style reference. Do not copy reference-sheet grids, labels, or text into the output.",
            "- Preserve each character's face, hair, proportions, costume, accessories, and left/right asymmetries. Keep prop ownership, eyelines, screen direction, the 180-degree axis, time of day, and motivated lighting consistent across cuts.",
            "- Preserve the source art style unless the user requests another style. If no story is given, build one modest, plausible micro-event from the visible subjects and setting.",
            "Layout and annotations:",
            "- For six shots on a landscape canvas use three columns and two rows, read left to right then top to bottom; adapt the layout for other counts without empty cells. Use thin dividers and small gutters on a dark charcoal sheet (#141416) unless the user asks for another background.",
            "- The story frames must be 100% clean: no text, shot numbers, or badges inside the artwork. Put a compact caption strip below each frame with the shot number from 01, time range, shot scale, camera note, and one short action, in concise Simplified Chinese, e.g. \"[01] 0-3s | 景别 | 运镜 | 动作情绪\".",
            "- Output only this one storyboard image: no prose table, JSON, separate images, watermarks, or decorative headings.",
        ].join("\n"),
    },
    blockingStoryboard: {
        id: "blockingStoryboard",
        ratio: "16:9",
        label: "调度故事板",
        description: "每格分镜配一张俯视走位图，标出人物路线和机位",
        prompt: [
            "Create ONE blocking storyboard image containing 4–6 sequential shots of the user's short scene. Show the action and its spatial staging together: where each subject starts and ends, where they move, and where the camera is placed.",
            "Style and identity:",
            "- Match the source image's art style and rendering in every main story frame unless the user explicitly requests another style. Preserve identity, proportions, hairstyle, costume, and accessories.",
            "Planning and timing:",
            "- Target a 10–15 second scene, defaulting to 15 seconds and six shots. For each shot decide the key action, subject positions and facing, movement start and end points, camera placement or movement, shot scale, and duration. Time ranges are contiguous from 0.",
            "- Keep preparation, contact, consequence, and reaction in causal order. Alternate wider staging and intimate angles; do not add filler portraits.",
            "Paired layout:",
            "- Every shot card has a dominant main story frame in the upper two-thirds and a smaller, separate top-down blocking diagram in a technical strip below it. The main frame must be 100% clean: no text, numbers, arrows, or schematic marks inside it.",
            "- Use a dark charcoal sheet (#141416) with high-contrast light text unless the user asks otherwise. For six shots on a landscape sheet use three columns and two rows.",
            "Blocking diagrams:",
            "- Keep the same north-up orientation, scale, and landmark positions across diagrams. Show each subject with a consistent letter and facing direction; use a hollow start marker, a filled end marker, and a solid arrow for subject paths.",
            "- Mark the camera position, viewing direction, and field-of-view cone for every shot; use a dashed arrow for camera movement and 固定 for a static camera. Add one tiny legend.",
            "Labels and output:",
            "- Number shots from 01. Under each frame, add a concise Simplified Chinese caption with time range, shot scale, blocking note, and camera note, e.g. \"[01] 0-3s | 景别 | 走位调度 | 机位运镜\".",
            "- Output one cohesive blocking storyboard image, not a prose table, JSON, separate images, or watermarks.",
        ].join("\n"),
    },
    multiCameraGrid: {
        id: "multiCameraGrid",
        label: "多机位九宫格",
        description: "同一时刻的 9 个机位，从远景到特写、俯拍和仰拍",
        prompt: [
            "Generate a 3x3 director multi-camera contact sheet from the source image.",
            "Output requirements:",
            "- Final output must be one readable 3x3 grid contact sheet, not nine separate images.",
            "- Keep the same primary subject, costume, scene, time moment, and action. Do not add new characters, dialogue, story events, or unrelated props.",
            ...SAME_RATIO_CELLS,
            "- Vary only camera coverage: shot size, camera height, lens distance, and angle.",
            "- Add a small white label in the upper-left corner of every cell, in reading order:",
            "  [KF1 | 3s | ELS] extreme long shot, [KF2 | 2s | LS] long shot, [KF3 | 2s | MLS] medium long shot,",
            "  [KF4 | 2s | MS] medium shot, [KF5 | 2s | MCU] medium close-up, [KF6 | 2s | CU] close-up,",
            "  [KF7 | 1s | ECU] extreme close-up of the key detail, [KF8 | 2s | High-Angle] high-angle view, [KF9 | 2s | Low-Angle] low-angle view.",
            "- Use thin dark grid lines between cells; no large gutters or decorative border.",
            FULL_SHEET,
            "- Preserve identity, costume, lighting mood, color tone, and scene continuity across all cells.",
        ].join("\n"),
    },
    storyPitchGrid: {
        id: "storyPitchGrid",
        label: "剧情推演四宫格",
        description: "连续 4 格，把当前这一刻往下推进",
        prompt: [
            "Generate a 2x2 story pitch board from the source image.",
            "Output requirements:",
            "- Create four consecutive frames that expand the current story moment.",
            "- Keep the same characters, scene, and dramatic context; emphasize clear story progression and emotional beats.",
            ...SAME_RATIO_CELLS,
            "- Arrange the four same-ratio frames in a clean 2x2 grid with thin dividers.",
            FULL_SHEET,
        ].join("\n"),
    },
    storyboard25Grid: {
        id: "storyboard25Grid",
        label: "25 宫格分镜",
        description: "5×5 连贯镜头序列，围绕画面里的同一事件",
        prompt: [
            "Generate a 5x5 cinematic storyboard shot sequence from the source image.",
            "Output requirements:",
            "- Final output must be one readable 5x5 storyboard contact sheet, not 25 separate images.",
            "- Build a coherent shot progression around the same core event in the source image. Do not create random variants, unrelated future scenes, or a new ending.",
            "- Preserve the visible subjects, identities, costumes, environment, lighting mood, and key objects. Do not invent dialogue, extra characters, or props that are not visible or strongly implied.",
            "- Organize the cells like an editable film sequence: 1-3 establishing coverage; 4-6 subject close-ups or reactions; 7-10 alternate angles; 11-15 step-by-step progression of the key action; 16-19 inserts of key details; 20-22 pause, reaction, or atmosphere beats; 23-25 restrained resolution in the same scene.",
            "- Mix wide, medium, close-up, extreme close-up, insert, and reaction shots; avoid repeating the same composition.",
            "- Number each cell unobtrusively in the upper-left corner from 1 to 25.",
            ...SAME_RATIO_CELLS,
            "- Arrange the twenty-five same-ratio frames in a clean 5x5 grid with thin dividers.",
            FULL_SHEET,
        ].join("\n"),
    },
    characterFourView: {
        id: "characterFourView",
        label: "角色四视图",
        description: "左侧大幅头肩照，右侧颈线以下正、侧、背三面并排",
        ratio: "16:9",
        prompt: [
            "Create ONE landscape character reference sheet of the same subject. Use four views in a single horizontal strip, never a 2x2 grid. LEFT, about 40% of the sheet: one large frontal head-and-shoulders portrait, from crown to collarbones, with the entire head, hair silhouette and face clearly readable. This is the only head anywhere on the sheet. RIGHT, the remaining 60%: three equal-width wardrobe views, in this exact order: front, true 90-degree side, back. Frame each from the base of the neck to the soles of both shoes. Use a clean photographic crop at the neckline, like a wardrobe catalogue: the head is simply outside each frame, not removed from the body. No faces, hair or head silhouettes in the three right panels. Align necklines and soles across all three; keep the feet fully visible.",
            "Use the source character as the identity and wardrobe reference. Match facial structure, age, skin tone, body proportions, garment construction, colors, materials, shoes and asymmetric accessories; do not mirror left and right. Keep the same relaxed pose, neutral backdrop, soft even light and the source's rendering style. No secondary portraits, duplicate limbs, captions, labels, frames or watermark.",
        ].join("\n\n"),
    },
    characterThreeView: {
        id: "characterThreeView",
        ratio: "16:9",
        label: "角色三视图",
        description: "正面、侧面、背面全身设定图",
        prompt: [
            "Generate a clean character three-view sheet from the source image.",
            "Output requirements:",
            "- Show front, side, and back full-figure views of the same character.",
            "- Preserve face identity, body proportions, costume details, and style.",
            "- Keep the presentation clean and reference-friendly on a plain background.",
            "- Final output must be a single three-view character sheet.",
        ].join("\n"),
    },
    characterFaceThreeView: {
        id: "characterFaceThreeView",
        ratio: "3:2",
        label: "脸部三视图",
        description: "正面、四分之三侧面、侧面头像设定",
        prompt: [
            "Generate a clean three-view face sheet from the source image.",
            "Output requirements:",
            "- Show front view, three-quarter view, and side view of the same face.",
            "- Preserve facial identity, age, hairstyle, skin tone, and expression logic.",
            "- Use a clean reference-sheet style with a compact three-view layout.",
        ].join("\n"),
    },
    productThreeView: {
        id: "productThreeView",
        ratio: "3:2",
        label: "产品三视图",
        description: "正面、侧面、背面产品设定图",
        prompt: [
            "Generate a clean three-view product reference sheet from the source image.",
            "Output requirements:",
            "- Show front, side, and back or alternate views of the same product.",
            "- Preserve materials, silhouette, proportions, and key details.",
            "- Use a clean product reference layout with neutral presentation.",
            "- Final output must be a single three-view sheet.",
        ].join("\n"),
    },
};

/**
 * @图片1 指向连线进来的原图。预设比例和原图比例都可在生成面板里覆盖。
 */
export function createImagePresetNode(source: CanvasNodeData, id: string, presetId: ImagePresetToolId): CanvasNodeData {
    const preset = IMAGE_PRESET_TOOLS[presetId];
    const prompt = `@图片1\n${preset.prompt}`;
    const ratio = preset.ratio?.split(":").map(Number);
    return {
        id,
        type: CanvasNodeType.Image,
        title: `${source.title || "图片"} · ${preset.label}`,
        position: { x: source.position.x + source.width + 96, y: source.position.y },
        width: source.width,
        height: ratio ? Math.round(source.width * ratio[1] / ratio[0]) : source.height,
        metadata: mediaGeneratorMetadata({
            prompt,
            composerContent: prompt,
            generationMode: "image",
            generationType: "edit",
            imageSizeSource: "reference",
            imagePresetRatio: preset.ratio,
        }),
    };
}
