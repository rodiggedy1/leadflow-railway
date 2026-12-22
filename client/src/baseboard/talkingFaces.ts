// Talking photos in the morning meeting (owner-approved 2026-12-20): where each AI teammate's mouth and eyes are on
// their photo, found once with face-detection software and checked by eye (2026-12-20). Every number is a share of the photo's width
// (x, and all sizes) or height (y), so it fits any size the photo is shown at. A teammate without marks keeps the still photo.

export type EyeMarks = { x: number; y: number; a: number; b: number };
/** x, y: the middle of the line between the lips; ang: the mouth's tilt (radians); hw: half the mouth's width;
 *  smile: how far the corners sit above the middle; chin, nose: distance from the lips down to the chin / up to the nose. */
export type FaceMarks = {
  x: number; y: number; ang: number; hw: number; smile: number; chin: number; nose: number; lipLo: number; lipUp: number;
  eyes: [EyeMarks, EyeMarks];
  /** Wears glasses: no blinking (closing the eyes would bend the frames). */
  glasses?: true;
};

export const FACE_MARKS: Record<string, FaceMarks> = {
  amara: { x: 0.5543, y: 0.4865, ang: -0.314, hw: 0.0947, smile: 0.01, chin: 0.121, nose: 0.0451, lipLo: 0.0283, lipUp: 0.0215, eyes: [{ x: 0.4208, y: 0.3622, a: 0.0434, b: 0.0178 }, { x: 0.5961, y: 0.3096, a: 0.0425, b: 0.0174 }] , glasses: true },
  arjun: { x: 0.5311, y: 0.5138, ang: -0.255, hw: 0.0982, smile: 0.0099, chin: 0.1311, nose: 0.0538, lipLo: 0.0241, lipUp: 0.0166, eyes: [{ x: 0.3941, y: 0.3624, a: 0.0467, b: 0.0197 }, { x: 0.5839, y: 0.3161, a: 0.0467, b: 0.0194 }] , glasses: true },
  bloom: { x: 0.57, y: 0.5328, ang: -0.154, hw: 0.0924, smile: 0.0163, chin: 0.122, nose: 0.0444, lipLo: 0.0191, lipUp: 0.0112, eyes: [{ x: 0.4566, y: 0.3811, a: 0.0417, b: 0.018 }, { x: 0.6323, y: 0.3537, a: 0.0426, b: 0.0177 }] },
  desmond: { x: 0.5279, y: 0.4839, ang: -0.231, hw: 0.1031, smile: 0.0138, chin: 0.1383, nose: 0.0514, lipLo: 0.0271, lipUp: 0.0161, eyes: [{ x: 0.4003, y: 0.3319, a: 0.0457, b: 0.0171 }, { x: 0.5794, y: 0.2939, a: 0.0448, b: 0.0169 }] },
  diego: { x: 0.5298, y: 0.5004, ang: -0.304, hw: 0.1022, smile: 0.0116, chin: 0.1343, nose: 0.0504, lipLo: 0.0247, lipUp: 0.0193, eyes: [{ x: 0.3943, y: 0.3572, a: 0.0468, b: 0.0195 }, { x: 0.575, y: 0.3049, a: 0.0469, b: 0.0194 }] },
  elena: { x: 0.5448, y: 0.5033, ang: -0.31, hw: 0.0939, smile: 0.0148, chin: 0.1185, nose: 0.05, lipLo: 0.0283, lipUp: 0.0214, eyes: [{ x: 0.4074, y: 0.3702, a: 0.0426, b: 0.0179 }, { x: 0.5882, y: 0.3135, a: 0.0441, b: 0.0184 }] , glasses: true },
  felix: { x: 0.5201, y: 0.4943, ang: -0.181, hw: 0.1013, smile: 0.011, chin: 0.1352, nose: 0.0477, lipLo: 0.0252, lipUp: 0.0174, eyes: [{ x: 0.4051, y: 0.3439, a: 0.0463, b: 0.0179 }, { x: 0.5858, y: 0.3149, a: 0.0464, b: 0.0173 }] },
  grant: { x: 0.5212, y: 0.4936, ang: -0.273, hw: 0.098, smile: 0.0113, chin: 0.1387, nose: 0.0524, lipLo: 0.0221, lipUp: 0.013, eyes: [{ x: 0.3935, y: 0.3422, a: 0.0445, b: 0.0178 }, { x: 0.568, y: 0.2969, a: 0.046, b: 0.0186 }] },
  kai: { x: 0.5302, y: 0.5145, ang: -0.272, hw: 0.0998, smile: 0.0121, chin: 0.1317, nose: 0.0522, lipLo: 0.0253, lipUp: 0.0187, eyes: [{ x: 0.3928, y: 0.368, a: 0.0452, b: 0.0185 }, { x: 0.5759, y: 0.3197, a: 0.0444, b: 0.018 }] , glasses: true },
  leela: { x: 0.5536, y: 0.4918, ang: -0.28, hw: 0.0974, smile: 0.0164, chin: 0.1197, nose: 0.0462, lipLo: 0.0296, lipUp: 0.0222, eyes: [{ x: 0.4155, y: 0.3607, a: 0.0472, b: 0.0185 }, { x: 0.5993, y: 0.3073, a: 0.0466, b: 0.0184 }] },
  mabel: { x: 0.518, y: 0.4908, ang: -0.284, hw: 0.1072, smile: 0.0104, chin: 0.1293, nose: 0.0562, lipLo: 0.0275, lipUp: 0.0199, eyes: [{ x: 0.3719, y: 0.3543, a: 0.0464, b: 0.0187 }, { x: 0.5702, y: 0.298, a: 0.0471, b: 0.0191 }] , glasses: true },
  marcus: { x: 0.524, y: 0.5016, ang: -0.284, hw: 0.1078, smile: 0.0126, chin: 0.1377, nose: 0.0542, lipLo: 0.0334, lipUp: 0.0235, eyes: [{ x: 0.3872, y: 0.3586, a: 0.048, b: 0.0181 }, { x: 0.576, y: 0.3108, a: 0.0483, b: 0.0175 }] },
  maya: { x: 0.5904, y: 0.5358, ang: -0.16, hw: 0.0922, smile: 0.0137, chin: 0.1106, nose: 0.0392, lipLo: 0.0276, lipUp: 0.0198, eyes: [{ x: 0.4585, y: 0.413, a: 0.0466, b: 0.0174 }, { x: 0.6479, y: 0.384, a: 0.0412, b: 0.0165 }] },
  nia: { x: 0.5803, y: 0.4814, ang: -0.264, hw: 0.0947, smile: 0.0159, chin: 0.1247, nose: 0.0542, lipLo: 0.0346, lipUp: 0.0252, eyes: [{ x: 0.4262, y: 0.3445, a: 0.0513, b: 0.0209 }, { x: 0.621, y: 0.2956, a: 0.0447, b: 0.02 }] },
  rafael: { x: 0.5297, y: 0.5068, ang: -0.273, hw: 0.101, smile: 0.0153, chin: 0.1429, nose: 0.0465, lipLo: 0.0267, lipUp: 0.0172, eyes: [{ x: 0.4016, y: 0.36, a: 0.0463, b: 0.0171 }, { x: 0.5789, y: 0.3145, a: 0.0467, b: 0.0166 }] },
  scarlett: { x: 0.5349, y: 0.479, ang: -0.297, hw: 0.0997, smile: 0.0171, chin: 0.1197, nose: 0.0468, lipLo: 0.0288, lipUp: 0.0213, eyes: [{ x: 0.3936, y: 0.3514, a: 0.0484, b: 0.0192 }, { x: 0.5816, y: 0.2949, a: 0.0475, b: 0.0195 }] },
  sofia: { x: 0.5583, y: 0.503, ang: -0.292, hw: 0.0973, smile: 0.014, chin: 0.1246, nose: 0.0501, lipLo: 0.0307, lipUp: 0.0235, eyes: [{ x: 0.4154, y: 0.3706, a: 0.0465, b: 0.0208 }, { x: 0.6082, y: 0.3178, a: 0.0459, b: 0.0204 }] , glasses: true },
  vivian: { x: 0.5408, y: 0.4919, ang: -0.313, hw: 0.0977, smile: 0.0149, chin: 0.1219, nose: 0.0503, lipLo: 0.0294, lipUp: 0.0213, eyes: [{ x: 0.3965, y: 0.3564, a: 0.0487, b: 0.0184 }, { x: 0.5792, y: 0.2996, a: 0.0475, b: 0.0182 }] },
  zuri: { x: 0.5704, y: 0.5124, ang: -0.286, hw: 0.0987, smile: 0.0162, chin: 0.1229, nose: 0.0468, lipLo: 0.0339, lipUp: 0.0253, eyes: [{ x: 0.4303, y: 0.3822, a: 0.0466, b: 0.02 }, { x: 0.622, y: 0.329, a: 0.0461, b: 0.0197 }] , glasses: true },
};

/** A teammate's marks by first name ("Maya", "maya"), or null. */
export function faceMarksFor(name: string | null | undefined): FaceMarks | null {
  if (!name) return null;
  return FACE_MARKS[name.trim().toLowerCase()] ?? null;
}
