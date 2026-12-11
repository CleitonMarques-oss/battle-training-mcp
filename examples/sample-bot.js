// Sample battle.training Armor controller (Season 3 rules s3).
//
// A small step up from the official starter (see sdk/controller-starter.js):
//   1. Focus fire — every gun aims at the SAME target (the weakest visible
//      enemy) instead of each unit shooting its nearest contact, so damage
//      concentrates and kills happen.
//   2. Artillery standoff — artillery holds at long range instead of driving
//      onto the objective; it only backs off when an enemy gets inside its
//      minimum range.
//   3. Low-HP retreat — a unit below 35% HP pulls back from its nearest
//      enemy instead of standing in the open (scouts especially).
//   4. Objective play — units still drive to the most valuable objective
//      they do not hold, steering around every tile the rules say a hull
//      cannot enter (read from h.rules.terrainSpeed, so it survives new
//      impassable classes — buildings are terrain class 8 in Season 3).
//
// Test it:  node sdk/local-test.mjs examples/sample-bot.js --rules s3 --seeds 20 --vs brawler,holder,random,hunter
// Or via the MCP server: battle_test_controller with source_file examples/sample-bot.js.

const FP = 65536;
const FULL = 4096;

let rules, map, side, hill;

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) { return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function passable(x, y) {
  const tx = Math.floor(x / FP), ty = Math.floor(y / FP);
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return false;
  return (rules.terrainSpeed[map.terrain[ty * map.width + tx]] ?? 0) > 0;
}
function pickObjective(objectives, x, y) {
  let best = null, score = -1;
  for (const o of objectives || []) {
    if (o.owner === side && o.state === "held") continue;
    const s = o.weight / (1 + dist(x, y, o.x, o.y) / FP);
    if (s > score) { score = s; best = o; }
  }
  return best ? [best.x, best.y] : hill;
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    // 1 MBT for the line, 2 scouts for spotting, 1 artillery for reach: 4+2+2+4 = 12 points (the budget).
    const pick = ["mbt", "scout", "scout", "artillery"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every((k) => d.roster.includes(k)) ? pick : undefined;
  },

  hello(h) {
    rules = h.rules; map = h.map; side = h.side;
    hill = [Math.floor(map.width / 2) * FP + FP / 2, Math.floor(map.height / 2) * FP + FP / 2];
  },

  tick(o) {
    // Focus fire: one shared target — the weakest visible enemy.
    // Contacts carry hpFrac (fixed-point fraction of max HP), not hp.
    let focus = null, focusHp = Infinity;
    for (const c of o.contacts) {
      const hp = c.hpFrac ?? Infinity;
      if (hp < focusHp) { focusHp = hp; focus = c; }
    }

    const units = [];
    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const maxHp = spec.hp ?? spec.maxHp ?? 100;
      const hpFrac = (u.hp ?? maxHp) / maxHp;

      // Nearest contact (for movement decisions and retreat).
      let nearest = null, nearestD = Infinity;
      for (const c of o.contacts) {
        const d = dist(u.x, u.y, c.x, c.y);
        if (d < nearestD) { nearestD = d; nearest = c; }
      }

      // Movement.
      let goal = pickObjective(o.objectives, u.x, u.y);
      if (u.kind === "artillery") {
        // Hold at range: back off only if something is inside minimum range.
        goal = nearest && nearestD < spec.gun.minRange * 1.5
          ? [u.x * 2 - nearest.x, u.y * 2 - nearest.y]
          : null;
      } else if (hpFrac < 0.35 && nearest) {
        // Hurt: pull back from the nearest enemy.
        goal = [u.x * 2 - nearest.x, u.y * 2 - nearest.y];
      } else if (focus && nearestD < spec.gun.maxRange * 0.8 && u.kind !== "scout") {
        goal = null; // in range of the focus target: stop and shoot.
      }
      if (goal && o.canMove) {
        let want = angleTo(u.x, u.y, goal[0], goal[1]);
        const offsets = [0, 341, -341, 683, -683, 1024, -1024];
        for (const off of offsets) {
          const a = (want + off) & (FULL - 1);
          const rad = (a / FULL) * 2 * Math.PI;
          if (passable(u.x + Math.cos(rad) * FP * 1.5, u.y + Math.sin(rad) * FP * 1.5)) { want = a; break; }
        }
        const d = angDiff(u.heading, want);
        order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
        order.throttle = Math.abs(d) > 512 ? Math.round(FP * 0.2) : FP;
        if (u.blocked) { order.throttle = -FP; order.steer = FP; }
      }

      // Weapons: everybody shoots the focus target.
      const target = focus;
      if (target) {
        const best = dist(u.x, u.y, target.x, target.y);
        if (spec.gun.mode === "none") {
          if (spec.secondary && u.reload2 === 0 && best <= spec.secondary.maxRange) order.fire = true;
        } else if (spec.gun.mode === "direct") {
          order.aimAt = [target.x, target.y];
          const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, target.x, target.y))) <= spec.gun.aimTolerance;
          if (u.reload === 0 && aimed && best <= spec.gun.maxRange) order.fire = true;
        } else if (u.reload === 0 && best >= spec.gun.minRange && best <= spec.gun.maxRange) {
          order.fire = [target.x, target.y];
        }
      }
      units.push(order);
    }
    return { units };
  },
};
