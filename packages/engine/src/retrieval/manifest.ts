// Paths are relative to the read-only source root supplied by the platform.
export { STORY_VERSION as storyVersion } from "@xueluo/contracts/public";
export const manualPath = "00_开团与主持手册.md";
export const charactersPath = "01_人物.md";
export const originalPath = "02_原作文本.md";

// Verified historical release manifest hashes accepted when migrating or importing legacy saves.
export const legacyStoryReleases = {
  "v19.0": "4290b18ea5388a0f5a2d717261a136cd70ce16f9241ddf19c93b2fe7f32616b7",
  "v20.0": "516762253a4c8d81a4300522da0f3ec303c20a296184ba6de0446d9067a56ec6",
  "v22.0": "c16b174aa72b33f59a8adeaebc2ded6f91092b5453e6403a402257bb2536c93e",
  "v22.8": "075dd581536f7d669858d469f2818b00253127bd72401a817510ee92800180ba",
  "v23.3": "30d5a64e1b89dbc5bab88bd7f1d98417af8b86955a508e9f91fa121a1060f28b",
  "v23.4": "30d5a64e1b89dbc5bab88bd7f1d98417af8b86955a508e9f91fa121a1060f28b",
  "v24.1": "3893611f5afe058b70b772e7ee2bcee0c675478c70e246ea09cff0d7c356346f",
  "v24.5": "c04a3d95a30e25e52a49767f8df18790375856dfcc00704615f04c9781cdec7a",
} as const;

export const sourceInventory = [
  { path: manualPath, size: 229800, sha256: "6743ee453e248066b9bc1941f0f56ec0da49eb433792ab96adc6a3d17490c11d" },
  { path: charactersPath, size: 115190, sha256: "8ac239f35f90e5253d81e1ab6981346206c2dbd38a1114433fffae3c42e48a27" },
  { path: originalPath, size: 7146449, sha256: "e14915d0e263ce80f50800ffbe81dd2e97daac95ba79760be9bcef5cb20b58e2" },
  { path: "CG/01.png", size: 2843206, sha256: "e482b8b2ced8ae3b9e44e53aac860ca62d2fd893b38d127d88f8b8b62c935c7d" },
  { path: "CG/02.png", size: 2824588, sha256: "b28c1b2616ffa667afd0d068b2082f90c5648eb51d5f170104f842d0eb66cfd3" },
  { path: "CG/03.png", size: 2596057, sha256: "e131e1ff5c9214e9f0b45933934a7d4029cfd4b8b5069ce0f796387fa38d9a9f" },
  { path: "CG/04.png", size: 3161127, sha256: "be8b93011266b6cf219f9a5db38096688fb38a9cbf2d4ebf554f7bf4d63a72a3" },
  { path: "CG/05.png", size: 2291812, sha256: "95b09d3bbc7c9b06895bb79863dc65879e28d8c2f0f9f0f5c581eaa43f8db4e6" },
  { path: "CG/06.png", size: 3328758, sha256: "71cab91250dad45ac8f942f60409b661088c6b3be631373b762e05467402d149" },
  { path: "CG/07.png", size: 3677298, sha256: "5ca7683627a4b1839c013576e9348c936b0de850d715354eca31227071c193af" },
] as const;

export const ruleSources = {
  fixedIntro: { path: manualPath, anchor: "fixed-intro", kind: "author_rule" },
  gateOpening: { path: manualPath, title: "第一段 队伍里", kind: "author_rule" },
  gateTutorial: { path: manualPath, title: "第三段 偷听教学", kind: "author_rule" },
  ordinaryRoll: { path: manualPath, title: "2.2 一颗骰子，两种结果", kind: "author_rule" },
  templeInspection: { path: manualPath, anchor: "temple-night", kind: "author_rule" },
  wakingOnDay11: { path: manualPath, title: "5.3a 二月十一 那一眼", kind: "author_rule" },
  gufuHelp: { path: manualPath, title: "十二日下午遇见顾福", kind: "author_rule" },
  oldWaterGate: { path: manualPath, title: "水关与城门人情", kind: "author_rule" },
  mansionGateVisits: { path: manualPath, anchor: "gate-visits", kind: "author_rule" },
  mansionCourts: { path: manualPath, anchor: "palace-house", kind: "author_rule" },
  mansionPianpianVisit: { path: manualPath, anchor: "palace-visit", kind: "author_rule" },
  mansionPrinceVisit: { path: manualPath, anchor: "palace-prince", kind: "author_rule" },
  mansionChases: { path: manualPath, anchor: "palace-chase", kind: "author_rule" },
  mingyuTheater: { path: manualPath, anchor: "theatre-14", kind: "author_rule" },
  laolintou: { path: charactersPath, anchor: "lin", kind: "character_guidance" },
  huodeRite: { path: manualPath, title: "火德观与二月十三的法事", kind: "author_rule" },
  banquetPlayer: { path: manualPath, anchor: "banquet-player", kind: "author_rule" },
  banquetWineKitchen: { path: manualPath, anchor: "banquet-wine-kitchen", kind: "author_rule" },
  banquetWineAftermath: { path: manualPath, anchor: "banquet-wine-aftermath", kind: "author_rule" },
  banquetDeparture: { path: manualPath, anchor: "banquet-departure", kind: "author_rule" },
  banquetWineEpilogue: { path: manualPath, anchor: "banquet-pe-epilogue", kind: "author_rule" },
  day12Fan: { path: manualPath, anchor: "fan-12", kind: "author_rule" },
  npcEvidence: { path: manualPath, anchor: "npc-evidence", kind: "author_rule" },
  reflection: { path: charactersPath, anchor: "reflection", kind: "character_guidance" },
  reflectionRecognition: { path: charactersPath, anchor: "ref-r0", kind: "character_guidance" },
  reflectionBeijing: { path: charactersPath, anchor: "ref-r05", kind: "character_guidance" },
  reflectionFarewell: { path: charactersPath, anchor: "ref-r7", kind: "character_guidance" },
  reflectionContinuity: { path: charactersPath, anchor: "ref-continuity", kind: "character_guidance" },
  reflectionReconcile: { path: charactersPath, anchor: "ref-reconcile", kind: "character_guidance" },
  permission: { path: manualPath, title: "6.2 人物意愿与外部可行性", kind: "author_rule" },
  pause: { path: charactersPath, title: "三、气口：在哪里把这一轮交给玩家", kind: "character_guidance" },
  cg: { path: manualPath, anchor: "cg", kind: "conditional_event" },
  unknownVoiceControl: { kind: "synthetic", reference: "08§4 S03 未确认声源身份" },
  ordinaryDc13Control: { kind: "synthetic", reference: "08§2 S01-C 普通骰" },
} as const;
