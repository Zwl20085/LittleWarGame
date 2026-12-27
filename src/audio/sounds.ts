/** Every sound of the game; each has recorded takes in public/assets/audio/manifest.json. */
export const SOUND_IDS = [
  'rifleCrack', 'rifleVolley', 'mgFast', 'mgSlow', 'mortarTube', 'mortarWhistle', 'expMortar', 'shellArrival',
  'cannonL', 'cannonM', 'atGun', 'cannonH', 'salvoLaunch', 'howReport', 'howFar', 'expSmall', 'expMedium',
  'expHeavy', 'bridgeBlow', 'collapse', 'buildingHit', 'brewUp', 'engTankIdle', 'engTankDrive', 'engTruck',
  'engPlane', 'trainChuff', 'trainWheels', 'march', 'dig', 'ambWind', 'ambWindWinter', 'ambBirds', 'ambForest',
  'ambRiver', 'ambTown', 'bedSmallArms', 'bedArty', 'trainWhistle', 'armourHit', 'ricochet', 'unitLost', 'stamp',
  'chime', 'toll', 'alarm', 'teleprinter', 'radio', 'ambRain', 'ambSnow', 'bulletHit', 'click', 'rumble',
] as const;

export type SoundId = (typeof SOUND_IDS)[number];
