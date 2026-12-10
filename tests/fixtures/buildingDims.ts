/** Nominal kit dimensions as the Blender scripts write them (assets-src/buildings/*_modules.py DIMS). */
export const TOWN_DIMS: Record<string, number> = {
  bay: 2.9, storey: 3.0, plinth: 0.55, skirt: -0.8, roofDepth: 8.0, roofRise: 3.6, overhang: 0.45, verge: 0.3,
  blockBay: 3.2, blockStorey: 3.2, blockPlinth: 0.6, blockGround: 4.0, cornice: 1.0, dormerSlope: 1.0, chimneyTop: 2.2,
  parapet: 1.1, mansardBreak: 0.62, mansardInset: 0.22, ruinHeight: 6.0,
};

export const FACTORY_DIMS: Record<string, number> = {
  bay: 3.84, height: 10.5, plinth: 0.6, skirt: -0.8, tooth: 6.4, toothDepth: 15.0, toothRise: 3.0, chimney: 27.4,
};

export const LANDMARK_DIMS: Record<string, number> = {
  churchBay: 3.6, churchWall: 9.0, towerSide: 5.0, towerBase: 8.0, belfry: 5.0, spire: 14.0,
  barnBay: 3.0, barnWall: 4.5,
};
