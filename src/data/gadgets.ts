import type { ClassId, GadgetId } from '../types';

export interface GadgetDef {
  id: GadgetId;
  classId: ClassId;
  name: string;
  /** Short line shown in the lobby pick list. */
  shortDesc: string;
  /** Full description shown in the lobby detail panel. */
  desc: string;
  /** Path to the icon SVG, relative to /assets/icons/gadgets/. */
  icon: string;
  /** Base cooldown in seconds. Mines use a per-mine recharge instead. */
  cooldownSec: number;
  colorHex: string;
}

export const GADGETS: Record<GadgetId, GadgetDef> = {
  // ---------------------------------------------------------------- Fighter
  brawler_grapple: {
    id: 'brawler_grapple',
    classId: 'brawler',
    name: 'Grapple Hook',
    shortDesc: 'Hook an enemy, drag them into melee range.',
    desc:
      'Fires a grapple that yanks the first enemy it touches into your face and locks them down for 0.5s (they cannot move or shoot). A tank with an active shield cannot be hooked.',
    icon: 'brawler_grapple.svg',
    cooldownSec: 12,
    colorHex: '#22e6ff',
  },
  brawler_wavebreak: {
    id: 'brawler_wavebreak',
    classId: 'brawler',
    name: 'Wave Breaker',
    shortDesc: 'Long-range heavy damage shot.',
    desc:
      'Charges a heavy kinetic slug and fires it at long range for heavy damage. It pierces crates on the way.',
    icon: 'brawler_wavebreak.svg',
    cooldownSec: 10,
    colorHex: '#f97316',
  },
  brawler_adrenaline: {
    id: 'brawler_adrenaline',
    classId: 'brawler',
    name: 'Adrenal Surge',
    shortDesc: 'Burst of speed and attack rate.',
    desc:
      'For 4s you move 40% faster and attack 30% faster. Pure aggression — no damage bonus, just tempo.',
    icon: 'brawler_adrenaline.svg',
    cooldownSec: 10,
    colorHex: '#fbbf24',
  },

  // ------------------------------------------------------------------- Tank
  mech_bulwark: {
    id: 'mech_bulwark',
    classId: 'mech',
    name: 'Aegis Bulwark',
    shortDesc: 'Directional shield + 500 HP/s regen.',
    desc:
      'Raises a directional shield for 3s that blocks ALL damage coming from the direction you are facing, while healing you 500 HP per second.',
    icon: 'mech_bulwark.svg',
    cooldownSec: 10,
    colorHex: '#93c5fd',
  },
  mech_damagebank: {
    id: 'mech_damagebank',
    classId: 'mech',
    name: 'Damage Bank',
    shortDesc: 'Store 40% of damage taken, then fire it back.',
    desc:
      'For 5s you take 30% less damage and bank 40% of every hit you take (measured before mitigation). You cannot auto-attack while banking. Press again to discharge the stored damage at an enemy.',
    icon: 'mech_damagebank.svg',
    cooldownSec: 8,
    colorHex: '#a78bfa',
  },
  mech_taunt: {
    id: 'mech_taunt',
    classId: 'mech',
    name: 'Taunt Roar',
    shortDesc: 'Pull and stun nearby enemies.',
    desc:
      'Bellows a sonic taunt that drags all enemies within 5 tiles toward you and stuns them for 0.8s. Lets you choose a fight instead of running from one.',
    icon: 'mech_taunt.svg',
    cooldownSec: 12,
    colorHex: '#f472b6',
  },

  // ---------------------------------------------------------------- Support
  medic_globalheal: {
    id: 'medic_globalheal',
    classId: 'medic',
    name: 'Global Pulse',
    shortDesc: 'Heal every ally for 27% of max HP.',
    desc:
      'A support pulse that instantly restores 27% of max HP to every ally on the field, including you.',
    icon: 'medic_globalheal.svg',
    cooldownSec: 12,
    colorHex: '#4ade80',
  },
  medic_redgun: {
    id: 'medic_redgun',
    classId: 'medic',
    name: 'Red Circuit',
    shortDesc: 'Your damage heals allies instead.',
    desc:
      'For 7s your weapon turns red: every damage you deal to an enemy is redirected as healing to your most wounded ally (or the nearest one). If no ally is close, you heal yourself instead.',
    icon: 'medic_redgun.svg',
    cooldownSec: 10,
    colorHex: '#ef4444',
  },
  medic_nanobarrier: {
    id: 'medic_nanobarrier',
    classId: 'medic',
    name: 'Nano Barrier',
    shortDesc: 'Shield allies in a field.',
    desc:
      'Deploys a 4-tile nanite barrier for 5s that grants every ally inside it a 1200 HP shield. Damage still gets through, but far less of it.',
    icon: 'medic_nanobarrier.svg',
    cooldownSec: 10,
    colorHex: '#34d399',
  },

  // ------------------------------------------------------------------ Rogue
  assassin_dashfrenzy: {
    id: 'assassin_dashfrenzy',
    classId: 'assassin',
    name: 'Dash Frenzy',
    shortDesc: 'Every attack becomes a dash for 5s.',
    desc:
      'For 5s all of your attacks become dashes instead of your normal slash mix — you blink straight through enemies and deal dash damage on every single shot.',
    icon: 'assassin_dashfrenzy.svg',
    cooldownSec: 10,
    colorHex: '#e879f9',
  },
  assassin_poisonfrenzy: {
    id: 'assassin_poisonfrenzy',
    classId: 'assassin',
    name: 'Venom Frenzy',
    shortDesc: 'Every attack becomes a venom slash for 5s.',
    desc:
      'For 5s all of your attacks become slashes that apply Venom, burning 10-20% of the target\'s health over time. The percentage scales up against high-max-HP targets.',
    icon: 'assassin_poisonfrenzy.svg',
    cooldownSec: 10,
    colorHex: '#84cc16',
  },
  assassin_toxicflask: {
    id: 'assassin_toxicflask',
    classId: 'assassin',
    name: 'Toxic Flask',
    shortDesc: 'Lob a lingering poison pool.',
    desc:
      'Lobs a flask that bursts into a 3.5-tile toxic pool for 5s, applying Venom Poison to anything standing in it.',
    icon: 'assassin_toxicflask.svg',
    cooldownSec: 10,
    colorHex: '#a3e635',
  },

  // ----------------------------------------------------------------- Sniper
  hunter_mines: {
    id: 'hunter_mines',
    classId: 'hunter',
    name: 'Proximity Mines',
    shortDesc: 'Lay up to 3 hidden mines.',
    desc:
      'Plants proximity mines along your path. You carry 3; each takes 15s to recharge and you need 3s between plants. Mines cannot stack on the same spot and stay invisible to every enemy class except the Neon Assassin.',
    icon: 'hunter_mines.svg',
    cooldownSec: 4,
    colorHex: '#fb923c',
  },
  hunter_scope: {
    id: 'hunter_scope',
    classId: 'hunter',
    name: 'Cyber Scope',
    shortDesc: 'Zoom out, shoot through walls.',
    desc:
      'For 3.5s your scope zooms out to reveal more of the arena and your shots punch through walls. Enemies can see the bullet direction and it leaves a fading trail.',
    icon: 'hunter_scope.svg',
    cooldownSec: 13,
    colorHex: '#38bdf8',
  },
  hunter_spotter: {
    id: 'hunter_spotter',
    classId: 'hunter',
    name: 'Spotter Rounds',
    shortDesc: 'Splitting rounds that hit multiple targets.',
    desc:
      'Fires a heavy slug that splits into 3 sub-rounds on impact, each dealing damage and applying a brief 30% slow.',
    icon: 'hunter_spotter.svg',
    cooldownSec: 12,
    colorHex: '#67e8f9',
  },

  // ------------------------------------------------------------ AOE Bomber
  hazard_concussion: {
    id: 'hazard_concussion',
    classId: 'hazard',
    name: 'Concussion Wave',
    shortDesc: 'Blast enemies out of melee range.',
    desc:
      'Detonates a concussive blast around you for 500 damage that shoves every enemy in melee range out to your optimal attack range. The blast pushes over walls.',
    icon: 'hazard_concussion.svg',
    cooldownSec: 10,
    colorHex: '#fb7185',
  },
  hazard_burnmode: {
    id: 'hazard_burnmode',
    classId: 'hazard',
    name: 'Burn Mode',
    shortDesc: 'A burning aura around you.',
    desc:
      'For 5s you ignite a 3.5-tile burn field centred on you that deals 80% of your damage (592) per tick to everything inside. The field stays behind even if you die during it.',
    icon: 'hazard_burnmode.svg',
    cooldownSec: 10,
    colorHex: '#f97316',
  },
  hazard_thermite: {
    id: 'hazard_thermite',
    classId: 'hazard',
    name: 'Thermite Charge',
    shortDesc: 'Wall-piercing burning charge.',
    desc:
      'Throws a thermite charge that burns straight through walls, dealing heavy damage in a 3-tile blast and igniting everything it touches with Burn.',
    icon: 'hazard_thermite.svg',
    cooldownSec: 10,
    colorHex: '#facc15',
  },

  // -------------------------------------------------------------- Trickster
  jester_luckydraw: {
    id: 'jester_luckydraw',
    classId: 'jester',
    name: 'Lucky Draw',
    shortDesc: 'Randomised chaos roll.',
    desc:
      'Rolls the dice: 35% instant 1500 HP heal, 35% a 3s damage surge (+60% attack damage), 30% a shock burst that damages and stuns nearby enemies. You never know which one you get.',
    icon: 'jester_luckydraw.svg',
    cooldownSec: 10,
    colorHex: '#f0abfc',
  },
  jester_mirrorshot: {
    id: 'jester_mirrorshot',
    classId: 'jester',
    name: 'Mirror Shot',
    shortDesc: 'A shot that fires back at you.',
    desc:
      'Fires a card that sails out, deals damage, then returns to you and strikes again on the way back. Doubles your damage if you line it up.',
    icon: 'jester_mirrorshot.svg',
    cooldownSec: 10,
    colorHex: '#22d3ee',
  },
  jester_twinchaos: {
    id: 'jester_twinchaos',
    classId: 'jester',
    name: 'Twin Chaos',
    shortDesc: 'Two attacks, two dice rolls.',
    desc:
      'Your next 4 attacks fire twice — once as your normal random mode and once as a bonus triple-card volley at 75% damage. Chaos squared.',
    icon: 'jester_twinchaos.svg',
    cooldownSec: 9,
    colorHex: '#f472b6',
  },

  // -------------------------------------------------------------- Disruptor
  glitcher_systemcrash: {
    id: 'glitcher_systemcrash',
    classId: 'glitcher',
    name: 'System Crash',
    shortDesc: 'Glitch-stun every enemy nearby.',
    desc:
      'Floods the area with corrupted code: every enemy within 6 tiles is glitch-stunned for 1.4s and takes 560 damage. Enemies hit by it cannot act or shoot.',
    icon: 'glitcher_systemcrash.svg',
    cooldownSec: 10,
    colorHex: '#bef264',
  },
  glitcher_datawipe: {
    id: 'glitcher_datawipe',
    classId: 'glitcher',
    name: 'Data Wipe',
    shortDesc: 'Steal super charge from enemies.',
    desc:
      'Erases 35% of every enemy\'s super charge within 7 tiles and converts half of it into your own super charge. Instantly cracks their carefully banked power.',
    icon: 'glitcher_datawipe.svg',
    cooldownSec: 10,
    colorHex: '#22e6ff',
  },
  glitcher_firewall: {
    id: 'glitcher_firewall',
    classId: 'glitcher',
    name: 'Firewall',
    shortDesc: 'A wall that eats enemy shots.',
    desc:
      'Deploys a 4-tile firewall for 6s that absorbs every enemy projectile that crosses it and blocks movement through it. A wall you can stand behind.',
    icon: 'glitcher_firewall.svg',
    cooldownSec: 10,
    colorHex: '#4ade80',
  },
};

/** The three gadgets each class can choose from, in lobby display order. */
export const GADGETS_BY_CLASS: Record<ClassId, GadgetId[]> = {
  brawler: ['brawler_grapple', 'brawler_wavebreak', 'brawler_adrenaline'],
  mech: ['mech_bulwark', 'mech_damagebank', 'mech_taunt'],
  medic: ['medic_globalheal', 'medic_redgun', 'medic_nanobarrier'],
  assassin: ['assassin_dashfrenzy', 'assassin_poisonfrenzy', 'assassin_toxicflask'],
  hunter: ['hunter_mines', 'hunter_scope', 'hunter_spotter'],
  hazard: ['hazard_concussion', 'hazard_burnmode', 'hazard_thermite'],
  jester: ['jester_luckydraw', 'jester_mirrorshot', 'jester_twinchaos'],
  glitcher: ['glitcher_systemcrash', 'glitcher_datawipe', 'glitcher_firewall'],
};

/** The gadget a player gets when they have not picked one explicitly. */
export const DEFAULT_GADGET_BY_CLASS: Record<ClassId, GadgetId> = {
  brawler: 'brawler_grapple',
  mech: 'mech_bulwark',
  medic: 'medic_globalheal',
  assassin: 'assassin_dashfrenzy',
  hunter: 'hunter_mines',
  hazard: 'hazard_concussion',
  jester: 'jester_luckydraw',
  glitcher: 'glitcher_systemcrash',
};

export function getGadgetDef(id: GadgetId): GadgetDef {
  return GADGETS[id];
}

export function getGadgetsForClass(classId: ClassId): GadgetDef[] {
  return GADGETS_BY_CLASS[classId].map((id) => GADGETS[id]);
}
