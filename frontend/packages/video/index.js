// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Ostrae's video engine. The UI lives in the app; this is the timeline
// model, the compositor, playback and export.

export * from "./src/time.js";
export * from "./src/timeline.js";
export {
  FrameCursor,
  StillCursor,
  cursorOf,
  openImage,
  openMedia,
  thumbnail,
} from "./src/media.js";
export {
  clipBox,
  drawFrame,
  gatherFrames,
  scheduleAudio,
  textLayout,
  TEXT_FONT,
} from "./src/compositor.js";
export { Player } from "./src/player.js";
export { FrameCache } from "./src/frame-cache.js";
export {
  DEFAULT_MASK,
  MASK_SHAPES,
  cleanCrop,
  cleanMask,
  cropRect,
  hasCrop,
} from "./src/shape.js";
export { stretch } from "./src/stretch.js";
export {
  MAX_EQ,
  MAX_PITCH,
  MIN_PITCH,
  VOICES,
  clipSound,
  waveform,
} from "./src/audio.js";
export {
  SOUNDS,
  SOUND_LICENCE,
  encodeWav,
  findSound,
  renderSound,
} from "./src/sounds.js";
export {
  ANIMATABLE,
  effectProp,
  EASES,
  EASE_CURVES,
  animated,
  bezierAt,
  canAnimate,
  easeAt,
  hasKeyframes,
  isAnimated,
  keysOf,
  valueAt,
} from "./src/keyframes.js";
export { exportMp4 } from "./src/exporter.js";
export { ensureAacEncoder } from "./src/aac.js";
export {
  BRUSH_MAX_POINTS,
  BRUSH_MAX_STROKES,
  BRUSH_MODES,
  cleanStrokePoints,
  cleanStrokes,
  cutOutSource,
  cutOutStrokes,
  frameAt,
  pictureAt,
} from "./src/brush.js";
export {
  EXPORT_QUALITIES,
  EXPORT_RATES,
  EXPORT_SIZES,
  exportPlan,
  exportSize,
} from "./src/export-plan.js";
export {
  DEFAULT_EFFECT_AMOUNT,
  DEFAULT_TRANSITION,
  EFFECTS,
  FILTERS,
  MAX_EFFECTS,
  TEMPLATES,
  TRANSITIONS,
  clipFilter,
  cutLook,
  detailPixel,
  effectSteps,
  filterCss,
  filterOps,
  findTemplate,
  transitionAt,
  transitionLook,
} from "./src/looks.js";
export {
  CURVE_CHANNELS,
  DEFAULT_CHROMA,
  GRADE_KEYS,
  HUE_CHANNELS,
  MAX_CURVE_POINTS,
  MAX_EXPOSURE,
  WHEELS,
  curveAt,
  curvesLut,
  gradeParams,
  gradePixel,
  hueCurveAt,
  hueLut,
  huePixel,
  needsGrade,
  opsMatrix,
} from "./src/grade.js";
export { gpuPass, hasGpu, setGpuOff } from "./src/gl.js";
export {
  LUT_LOOKS,
  LUT_SIZE,
  MAX_CUBE_SIZE,
  lutPixel,
  lutTable,
  parseCube,
} from "./src/lut.js";
export {
  DEFAULT_STICKER_COLOR,
  STICKERS,
  findSticker,
  stickerSize,
} from "./src/stickers.js";
export {
  DEFAULT_TEXT_MOTION,
  TEXT_MOTIONS,
  pieceLook,
  textMotionAt,
} from "./src/motion.js";
export {
  addCaptions,
  captionLines,
  CAPTION_MAX_CHARS,
  CAPTION_MAX_GAP,
  CAPTION_MAX_SECONDS,
  CAPTION_MIN_SECONDS,
  SPEECH_RATE,
  speechSpan,
  speechWav,
} from "./src/captions.js";
export {
  MATTE_KEY,
  MATTE_MAX_FRAMES,
  MATTE_MAX_SIDE,
  MATTE_RATE,
  matteFrames,
  mattePlan,
  matteSize,
  matteVideo,
  packFrames,
  unpackFrames,
  useCutOut,
} from "./src/matte.js";
export {
  STABILIZE_MAX_SHIFT,
  STABILIZE_MAX_ZOOM,
  STABILIZE_RATE,
  STABILIZE_SECONDS,
  STABILIZE_WIDTH,
  canStabilize,
  estimateShift,
  greyOf,
  motionOf,
  pathOf,
  smoothPath,
  stabilize,
} from "./src/stabilize.js";
