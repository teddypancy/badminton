import { COURT, LIMITS, SPEED_RANGES, PHYSICS, SPEED_BASELINE } from '../config/constants.js';
import { getDefaultApexForArc, getDefaultApexPosForArc } from '../models/shot.js';
import { dist2D } from '../utils/helpers.js';

// ========== 物理引擎 v0.2b / v0.5 ==========

export function getInitialSpeed(shot) {
  if (!shot || shot.isSetup) return 0;

  const arcType = shot.arcType;

  if (arcType === 'fast_press' || arcType === 'soft_press') {
    return getPressSpeed(shot);
  }

  return getArcSpeed(shot);
}

function estimatePressFlightTime(shot, speedKmh) {
  const from = shot.ballFrom;
  const to = shot.ballTo;
  const dist = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
  const speedMps = speedKmh / 3.6;
  return Math.max(0.3, dist / (speedMps * 0.3));
}

function estimatePlayerArrivalTime(shot) {
  const striker = shot.striker;
  const strikerIds = Object.keys(shot.players).filter(id => id.startsWith(striker));
  if (strikerIds.length === 0) return 0.5;

  const strikerPos = shot.players[strikerIds[0]];
  if (!strikerPos) return 0.5;

  const from = shot.ballFrom;
  const dist = Math.hypot(from.x - strikerPos.x, from.z - strikerPos.z);
  const speed = strikerPos.speed || 3.0;
  return dist / Math.max(0.5, speed);
}

function getPressSpeed(shot) {
  const from = shot.ballFrom;
  const arcType = shot.arcType;

  const isBackcourt = Math.abs(from.z) > 3.0;
  const range = isBackcourt
    ? SPEED_RANGES.backcourt[arcType]
    : SPEED_RANGES.frontcourt.high_soft_press;

  const { min, max } = range;

  if (arcType === 'soft_press') {
    return min;
  }

  let speed = Math.round((min + max) / 2);
  const playerArrivalTime = estimatePlayerArrivalTime(shot);

  for (let iter = 0; iter < 3; iter++) {
    const flightTime = estimatePressFlightTime(shot, speed);
    const waitTime = flightTime - playerArrivalTime;

    let newSpeed;
    if (waitTime > 1.0) {
      newSpeed = Math.round(min + (max - min) * 0.9);
    } else if (waitTime > 0.5) {
      newSpeed = Math.round(min + (max - min) * 0.7);
    } else if (waitTime > 0) {
      newSpeed = Math.round(min + (max - min) * 0.5);
    } else {
      newSpeed = Math.round(min + (max - min) * 0.3);
    }

    if (Math.abs(newSpeed - speed) < 5) {
      speed = newSpeed;
      break;
    }
    speed = newSpeed;
  }

  return speed;
}

function getArcSpeed(shot) {
  const from = shot.ballFrom;
  const to = shot.ballTo;
  const arcType = shot.arcType;

  const horizontalDist = dist2D(from, to);
  const apexHeight = shot.apexHeight || getDefaultApexForArc(arcType, from.y, to.y);
  const verticalRise = Math.max(0.1, apexHeight - (from.y || 1.0));

  const isBackcourt = Math.abs(to.z) > 3.0;

  let range;
  if (arcType === 'high_arc' || arcType === 'mid_high_arc') {
    if (isBackcourt) {
      range = SPEED_RANGES.backcourt.high_arc;
    } else {
      range = SPEED_RANGES.frontcourt.high_lift;
    }
  } else if (arcType === 'low_flat_arc') {
    if (horizontalDist < 6.0) {
      range = isBackcourt ? SPEED_RANGES.backcourt.near_flat : SPEED_RANGES.frontcourt.mid_low_near;
    } else {
      range = isBackcourt ? SPEED_RANGES.backcourt.far_flat : SPEED_RANGES.frontcourt.mid_low_far;
    }
  } else {
    range = SPEED_RANGES.backcourt.high_arc;
  }

  const { min, max } = range;

  const distFactor = Math.min(1.0, horizontalDist / 13.4);
  const heightFactor = Math.max(0, 1.0 - verticalRise / 8.0);

  const factor = distFactor * 0.6 + heightFactor * 0.4;

  return Math.round(min + (max - min) * factor);
}

export function getTrajectoryPoint(shot, t) {
  // 3C-1：回合結束拍（未吸附攔截點）ballFrom 為 null，直接回傳終點/安全點避免下游取址崩潰
  if (!shot || !shot.ballFrom) {
    return shot && shot.ballTo ? { x: shot.ballTo.x, y: shot.ballTo.y || 0.1, z: shot.ballTo.z } : { x: 0, y: 0.1, z: 0 };
  }
  if (!shot.ballTo) {
    return { x: shot.ballFrom.x, y: shot.ballFrom.y || 0.1, z: shot.ballFrom.z };
  }

  const arcType = shot.arcType;

  if (arcType === 'fast_press' || arcType === 'soft_press') {
    return getPressTrajectory(shot, t);
  }

  return getArcTrajectory(shot, t);
}

function getPressTrajectory(shot, t) {
  const from = shot.ballFrom;
  const to = shot.ballTo;
  const arcType = shot.arcType;

  const decay = arcType === 'fast_press' ? 1.8 : 1.2;
  const tDecay = (1 - Math.exp(-decay * t)) / (1 - Math.exp(-decay));

  const x = from.x + (to.x - from.x) * tDecay;
  const z = from.z + (to.z - from.z) * tDecay;
  let baseY = from.y + (to.y - from.y) * tDecay;

  const crossesNet = (from.z * to.z < 0);
  const totalDistZ = Math.abs(from.z) + Math.abs(to.z);
  const tNet = (crossesNet && totalDistZ > 0) ? Math.abs(from.z) / totalDistZ : 0.5;

  let netArcBonus = 0;
  if (crossesNet) {
    const linearNetY = from.y + (to.y - from.y) * tNet;
    const minSafeNetY = COURT.net_height + 0.10;
    if (linearNetY < minSafeNetY) {
      netArcBonus = (minSafeNetY - linearNetY) * Math.sin(t * Math.PI);
    }
  }
  const y = baseY + netArcBonus;

  return { x, y: Math.max(0.05, y), z };
}

function getArcTrajectory(shot, t) {
  const from = shot.ballFrom;
  const to = shot.ballTo;
  const arcType = shot.arcType;

  const userApex = shot.apexHeight !== undefined ? shot.apexHeight : getDefaultApexForArc(arcType, from.y, to.y);
  const apexH = Math.max(userApex, Math.max(from.y, to.y) + 0.05);
  const userApexPos = (shot.apexPos !== undefined) ? shot.apexPos : getDefaultApexPosForArc(arcType);

  const riseHeight = Math.max(0.1, apexH - (from.y || 1.0));
  const fallHeight = Math.max(0.1, apexH - (to.y || 0.1));
  const tUp = Math.sqrt(2 * riseHeight / PHYSICS.gravity) * PHYSICS.resistanceUp;
  const tDown = Math.sqrt(2 * fallHeight / PHYSICS.gravity) * PHYSICS.resistanceDown;
  const tApexTimeRatio = tUp / (tUp + tDown);

  let x, z;
  if (t <= tApexTimeRatio) {
    const normT = t / tApexTimeRatio;
    const horizProgress = normT * userApexPos;
    x = from.x + (to.x - from.x) * horizProgress;
    z = from.z + (to.z - from.z) * horizProgress;
  } else {
    const normT = (t - tApexTimeRatio) / (1 - tApexTimeRatio);
    const horizProgress = userApexPos + normT * (1 - userApexPos);
    x = from.x + (to.x - from.x) * horizProgress;
    z = from.z + (to.z - from.z) * horizProgress;
  }

  let y;
  if (t <= tApexTimeRatio) {
    const normT = t / tApexTimeRatio;
    y = from.y + (apexH - from.y) * Math.sin(normT * Math.PI / 2);
  } else {
    const normT = (t - tApexTimeRatio) / (1 - tApexTimeRatio);
    y = apexH - (apexH - to.y) * (normT * normT);
  }

  return { x, y: Math.max(0.05, y), z };
}

function getFlightDistance3D(shot) {
  const from = shot.ballFrom;
  const to = shot.ballTo;
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  return Math.hypot(dx, dz);
}

function getAverageSpeed(shot) {
  const initialKmh = getInitialSpeed(shot);
  if (initialKmh === 0) return 0;
  return Math.round(initialKmh * 0.6);
}

export function getFullDuration(shot) {
  if (!shot || shot.isSetup) return 1.0;
  // 3C-1：未吸附攔截點的回合結束拍 ballFrom/ballTo 可能為 null
  if (!shot.ballFrom || !shot.ballTo) return 1.0;

  const arcType = shot.arcType;
  const from = shot.ballFrom;
  const to = shot.ballTo;

  if (arcType === 'fast_press' || arcType === 'soft_press') {
    const dist = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    const speedKmh = getInitialSpeed(shot);
    const speedMps = speedKmh / 3.6;
    const factor = arcType === 'fast_press' ? 0.3 : 0.15;
    let duration = dist / (speedMps * factor);
    // v0.5：下網時，時長算到觸網點
    const netInfoPress = detectNetCollision(shot);
    if (netInfoPress.netted) {
      return Math.max(0.3, Math.min(2.0, duration * netInfoPress.t));
    }
    return Math.max(0.3, Math.min(2.0, duration));
  }

  const userApex = shot.apexHeight !== undefined ? shot.apexHeight : getDefaultApexForArc(arcType, from.y, to.y);
  const apexH = Math.max(userApex, Math.max(from.y, to.y) + 0.05);

  const riseHeight = Math.max(0.1, apexH - (from.y || 1.0));
  const fallHeight = Math.max(0.1, apexH - (to.y || 0.1));

  const tUp = Math.sqrt(2 * riseHeight / PHYSICS.gravity) * PHYSICS.resistanceUp;
  const tDown = Math.sqrt(2 * fallHeight / PHYSICS.gravity) * PHYSICS.resistanceDown;

  const duration = tUp + tDown;
  // v0.5：下網時，時長算到觸網點
  const netInfoArc = detectNetCollision(shot);
  if (netInfoArc.netted) {
    return Math.max(0.3, Math.min(6.0, duration * netInfoArc.t));
  }
  return Math.max(0.3, Math.min(6.0, duration));
}

export function getShotDuration(shot) {
  if (!shot || shot.isSetup) return 1.0;

  const fullDur = getFullDuration(shot);

  // C3-4：手動吸附攔截點優先（與 getEffectiveEnd 對齊，消滅雙源）
  if (shot.interception && shot.interception.t !== undefined) {
    return Math.max(0.3, fullDur * shot.interception.t);
  }

  if (shot.hitPoint && shot.hitPoint.t !== undefined) {
    return Math.max(0.3, fullDur * shot.hitPoint.t);
  }

  return fullDur;
}

export function getTotalRallyDuration(shots) {
  let total = 0;
  for (let i = 1; i < shots.length; i++) {
    total += getShotDuration(shots[i]);
  }
  return Math.max(0.1, total);
}

/**
 * v0.5：下網判定
 * 掃描 t=0..1，找第一個 z 穿越 0 的點；若該點 y ≤ COURT.net_height → 下網
 * 回傳 { netted: true, t, pt:{x,y,z} } 或 { netted: false }
 */
export function detectNetCollision(shot) {
  if (!shot || shot.isSetup || shot.pendingTo) return { netted: false };
  if (!shot.ballFrom || !shot.ballTo) return { netted: false };

  const from = shot.ballFrom;
  const to = shot.ballTo;
  // 未跨越網面（同側）→ 不可能下網
  if (from.z * to.z > 0) return { netted: false };

  const STEP = 0.005;
  let prevPt = getTrajectoryPoint(shot, 0);
  for (let t = STEP; t <= 1.0 + 1e-9; t += STEP) {
    const tc = Math.min(1.0, t);
    const pt = getTrajectoryPoint(shot, tc);
    if (prevPt.z * pt.z <= 0 && Math.abs(prevPt.z - pt.z) > 1e-6) {
      const ratio = Math.abs(prevPt.z) / (Math.abs(prevPt.z) + Math.abs(pt.z));
      const tNet = (tc - STEP) + ratio * STEP;
      const netPt = getTrajectoryPoint(shot, tNet);
      if (netPt.y <= COURT.net_height) {
        // v0.5：下網 = 未被攔截，清除可能殘留的攔截記錄，避免 getShotDuration 二次縮短
        shot.interception = null;
        shot.hitPoint = null;
        return { netted: true, t: tNet, pt: { x: netPt.x, y: netPt.y, z: netPt.z } };
      }
      return { netted: false };
    }
    prevPt = pt;
  }
  return { netted: false };
}

export function getEffectiveEnd(shot) {
  if (!shot) return null;
  const netInfo = detectNetCollision(shot);
  if (netInfo.netted) return netInfo.pt;
  if (shot.interception && shot.interception.pt) return shot.interception.pt;
  if (shot.hitPoint) return shot.hitPoint;
  return shot.ballTo;
}

// ========== v0.5 回合制：新增函數 ==========

/**
 * v0.5：移動速度 = dist(移動方起點, 攔截點) / 球的飛行時間
 */
export function computeMoveSpeed(moverStartPos, interceptPoint, flightTime) {
  if (!moverStartPos || !interceptPoint || flightTime <= 0) return 99;
  const dist = Math.hypot(interceptPoint.x - moverStartPos.x, interceptPoint.z - moverStartPos.z);
  return dist / flightTime;
}

/**
 * v0.5：回動速度 = dist(回動方起點, 回中位置) / 上一拍球的飛行時間
 */
export function computeRecoverSpeed(recovererStartPos, recoverCenterPos, prevShotFlightTime) {
  if (!recovererStartPos || !recoverCenterPos || prevShotFlightTime <= 0) return 99;
  const dist = Math.hypot(recoverCenterPos.x - recovererStartPos.x, recoverCenterPos.z - recovererStartPos.z);
  return dist / prevShotFlightTime;
}

/**
 * v0.5 第二步：落地判定（findInterception）
 * 掃描球軌跡 t=0..1（步進 0.005），篩選：
 *   1. 球在守方半場（由 startPos.z 推定：z >= 0 → A 半場 z >= 0.05；z < 0 → B 半場 z <= -0.05）
 *   2. 球高度在 targetLevel 對應區間（high 2.0–3.0 / mid 1.4–2.0 / low 0.1–1.4）
 *   3. 球員可到達：移動時間 = dist / speed ≤ 球到達時間 = t × 全程時間
 * 回傳 3–5 個可達點（最早 + 最晚必含，中間依軌跡長度均勻取 1–3 個）；
 * 無可達點 → 回傳空陣列（球落地、接不到）
 */
const LEVEL_BANDS = {
  high: { min: 2.0, max: 3.0, maxInclusive: true },
  mid:  { min: 1.4, max: 2.0, maxInclusive: false },
  low:  { min: 0.1, max: 1.4, maxInclusive: false }
};

export function findInterception(shot, startPos, speed, targetLevel = 'low') {
  if (!shot || shot.isSetup || shot.pendingTo) return [];
  if (!startPos || !shot.ballFrom || !shot.ballTo) return [];

  const duration = getFullDuration(shot);
  if (duration <= 0) return [];

  const band = LEVEL_BANDS[targetLevel] || LEVEL_BANDS.low;
  const safeSpeed = Math.max(0.01, speed);
  const defenderIsA = startPos.z >= 0;

  // 掃描並收集可達點
  const reachable = [];
  const STEP = 0.005;
  for (let t = 0; t <= 1.0 + 1e-9; t += STEP) {
    const tc = Math.min(1.0, t);
    const pt = getTrajectoryPoint(shot, tc);

    // 規則 1：球在守方半場
    const inDefenderArea = defenderIsA ? (pt.z >= 0.05) : (pt.z <= -0.05);
    if (!inDefenderArea) continue;

    // 規則 2：球高度在 targetLevel 對應區間
    if (pt.y < band.min) continue;
    if (band.maxInclusive ? (pt.y > band.max) : (pt.y >= band.max)) continue;

    const ballTime = tc * duration;
    if (ballTime <= 0) continue;
    const distance = Math.hypot(pt.x - startPos.x, pt.z - startPos.z);
    const moveTime = distance / safeSpeed;

    // 規則 3：移動時間 ≤ 球到達時間 → 可攔截
    if (moveTime > ballTime + 1e-9) continue;

    reachable.push({
      t: tc,
      time: ballTime,
      pt: { x: pt.x, y: pt.y, z: pt.z },
      height: pt.y,
      level: getHeightLevel(pt.y),
      distance: distance,
      moveSpeed: parseFloat((distance / ballTime).toFixed(2)),
      reachable: true
    });
  }

  if (reachable.length === 0) return [];
  // 可達點 ≤ 5：全數回傳（最早/最晚必在其中）
  if (reachable.length <= 5) return reachable;

  // 可達點 > 5：依軌跡長度均勻取 5 個（最早 + 最晚 + 中間 3 個）
  const cum = [0];
  for (let i = 1; i < reachable.length; i++) {
    const a = reachable[i - 1].pt;
    const b = reachable[i].pt;
    cum.push(cum[i - 1] + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
  }
  const totalLen = cum[cum.length - 1];
  const picked = [];
  for (let k = 0; k < 5; k++) {
    const target = (totalLen * k) / 4;
    let idx = cum.findIndex(c => c >= target - 1e-12);
    if (idx < 0) idx = reachable.length - 1;
    if (!picked.includes(reachable[idx])) picked.push(reachable[idx]);
  }
  return picked;
}

/**
 * v0.5 第二步：生成攔截點（委派 findInterception）
 * 速度沿用現有邏輯：prevMoveSpeed × ACCEL_MULTIPLIER，封頂 GLOBAL_CAP(5.4)
 * 只回傳 targetLevel 對應高度的攔截點（3–5 個，全部可達）
 */
export function generateInterceptPoints(shot, moverStartPos, moverSide, prevMoveSpeed, targetLevel = 'low') {
  if (!shot || shot.isSetup || shot.pendingTo) return [];
  if (!moverStartPos) return [];

  const accelCap = prevMoveSpeed * SPEED_BASELINE.ACCEL_MULTIPLIER;
  const speedCap = Math.min(accelCap, SPEED_BASELINE.GLOBAL_CAP);

  return findInterception(shot, moverStartPos, speedCap, targetLevel);
}

// ========== 診斷（v0.5 回合制優先，舊模型 fallback） ==========

export function checkPhysics(shot, shots, mode) {
  if (shot.isSetup) {
    return {
      valid: true,
      type: 'ok',
      msg: '調整發接發站位',
      stats: null
    };
  }
  if (shot.pendingTo) {
    return {
      valid: true,
      type: 'ok',
      msg: '點擊場地設定落點',
      stats: null
    };
  }

  const initialSpeedKmh = getInitialSpeed(shot);
  const averageSpeedKmh = getAverageSpeed(shot);
  const flightTime = getShotDuration(shot);
  const flightDist = getFlightDistance3D(shot);

  let netPassed = false;
  let minNetHeight = 99;
  for (let t = 0; t <= 1.0; t += 0.01) {
    const p = getTrajectoryPoint(shot, t);
    if (Math.abs(p.z) < 0.15) {
      netPassed = true;
      if (p.y < minNetHeight) minNetHeight = p.y;
    }
  }

  const stats = {
    initialSpeed: initialSpeedKmh,
    averageSpeed: averageSpeedKmh,
    flightDistance: flightDist,
    flightTime: flightTime,
    netClearance: minNetHeight,
    playerMovements: null
  };

  // 過網高度檢查（保留）
  if (netPassed && minNetHeight < COURT.net_height) {
    return {
      valid: false,
      type: 'warn',
      msg: `⚠️ 過網太低（${minNetHeight.toFixed(2)}m）`,
      stats
    };
  }

  // v0.5 回合制診斷（新模型優先）
  if (shot.interceptPoints && shot.interceptPoints.length > 0) {
    const reachablePoints = shot.interceptPoints.filter(p => p.reachable);
    const speeds = shot.interceptPoints.map(p => p.moveSpeed);
    const maxSpeed = Math.max(...speeds);

    // 所有攔截點速度超限
    if (reachablePoints.length === 0 && maxSpeed > SPEED_BASELINE.GLOBAL_CAP + 1e-6) {
      return {
        valid: true,
        type: 'warn',
        msg: '⚠️ 所有攔截點速度超限，球落地',
        stats: { ...stats, maxMoveSpeed: maxSpeed, interceptCount: shot.interceptPoints.length }
      };
    }

    // 有可達點，但當前選中點速度超限
    const selectedIdx = shot.selectedInterceptIndex ?? 0;
    const selected = shot.interceptPoints[selectedIdx];
    if (selected && selected.moveSpeed > SPEED_BASELINE.GLOBAL_CAP + 1e-6) {
      return {
        valid: true,
        type: 'warn',
        msg: `⚠️ 移動速度超限：${selected.moveSpeed.toFixed(1)}m/s`,
        stats: { ...stats, maxMoveSpeed: maxSpeed, interceptCount: shot.interceptPoints.length }
      };
    }

    // 移動時間 ≥ 球抵達時間
    if (selected && !selected.reachable) {
      return {
        valid: true,
        type: 'warn',
        msg: '⚠️ 移動方來不及，球落地',
        stats: { ...stats, maxMoveSpeed: maxSpeed, interceptCount: shot.interceptPoints.length }
      };
    }

    return { valid: true, type: 'ok', msg: '✓ 物理正常', stats };
  }

  // --- 舊模型 fallback（無 interceptPoints） ---
  const playerMovements = {};
  let maxDefenderRequiredSpeed = 0;
  let maxDefenderId = null;
  let maxStrikerRequiredSpeed = 0;
  let maxStrikerId = null;

  const striker = shot.striker;
  const defender = striker === 'A' ? 'B' : 'A';

  const diagIdx = shots.indexOf(shot);
  const diagPrevShot = diagIdx > 0 ? shots[diagIdx - 1] : null;

  Object.entries(shot.players).forEach(([id, p]) => {
    const startPos = (diagPrevShot?.previewPositions?.[id])
      ? diagPrevShot.previewPositions[id]
      : p;
    let endPos = shot.previewPositions?.[id] || p;
    if (id.startsWith(defender) && shot.hitPoint) {
      endPos = { x: shot.hitPoint.x, z: shot.hitPoint.z };
    }
    const dist = Math.hypot(endPos.x - startPos.x, endPos.z - startPos.z);
    const reqSpeed = dist / Math.max(0.1, flightTime);

    playerMovements[id] = {
      distance: dist,
      requiredSpeed: reqSpeed,
      currentSpeed: p.speed || 3.0
    };

    if (id.startsWith(defender)) {
      if (reqSpeed > maxDefenderRequiredSpeed) {
        maxDefenderRequiredSpeed = reqSpeed;
        maxDefenderId = id;
      }
    }

    if (id.startsWith(striker)) {
      if ((p.speed || 3.0) > maxStrikerRequiredSpeed) {
        maxStrikerRequiredSpeed = p.speed || 3.0;
        maxStrikerId = id;
      }
    }
  });

  const oldStats = { ...stats, playerMovements };

  if (maxStrikerId && maxStrikerRequiredSpeed > LIMITS.playerMaxSpeed + 0.05) {
    return {
      valid: false,
      type: 'warn',
      msg: `⚠️ 回中速度超限：${maxStrikerId} ${maxStrikerRequiredSpeed.toFixed(1)}m/s`,
      stats: oldStats
    };
  }

  return { valid: true, type: 'ok', msg: '✓ 物理正常', stats: oldStats };
}

// ========== 高度分級 ==========

export function getHeightLevel(y) {
  if (y < 0.1) return 'invalid';
  if (y >= 2.0) return 'high';
  if (y >= 1.4) return 'mid';
  return 'low';
}
