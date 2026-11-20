import { SPEED_BASELINE } from '../config/constants.js';
import { getState, getCurrentShot, getShots } from '../core/state.js';
import { checkPhysics, getFullDuration } from '../core/physics.js';
import { render2D } from '../2d/renderer.js';
import { renderSideProfile } from '../2d/sideprofile.js';
import { sync3DPositions } from '../3d/entities.js';
import { getPlayers } from '../models/player.js';
import { clamp } from '../utils/helpers.js';

// v0.5 3B：暴露移動/回動速度手動調整函數（供 inline onclick 呼叫）
window.__setMoveSpeed = function(value) {
  const shot = getCurrentShot();
  if (!shot || shot.isSetup) return;
  shot.moveSpeed = parseFloat(clamp(value, SPEED_BASELINE.NORMAL_MIN, SPEED_BASELINE.GLOBAL_CAP).toFixed(2));
  shot.moveSpeedOverride = true;
  updateParamPanel();
  render2D();
  sync3DPositions();
};

window.__setRecoverSpeed = function(value) {
  const shot = getCurrentShot();
  if (!shot || shot.isSetup) return;
  shot.recoverSpeed = parseFloat(clamp(value, SPEED_BASELINE.NORMAL_MIN, SPEED_BASELINE.GLOBAL_CAP).toFixed(2));
  shot.recoverSpeedOverride = true;
  updateParamPanel();
  render2D();
  sync3DPositions();
};

// v0.5 階段5：發球默認球路（第 1 拍切換正/反手時自動帶入，仍可手動改）
// 正手 → 低位 + 高球 + 頂點 6.0m；反手 → 低位 + 平球 + 頂點 1.7m
window.__serveForehand = function(isForehand) {
  const shot = getCurrentShot();
  const state = getState();
  window.setForehand(isForehand);
  if (shot && !shot.isSetup && state.currentShot === 1) {
    window.setArcType(isForehand ? 'high_arc' : 'low_flat_arc');
    // 頂點高度：正手 6.0m、反手 1.7m（setApexHeight 會設 apexOverride=true，用戶後續可手動改）
    window.setApexHeight(isForehand ? 6.0 : 1.7);
  }
};

// v0.5 3B：視角鎖定（panels.js 本地實作，避免 controls.js 快取相依問題）
let _isViewLocked = false;
function toggleViewLock() {
  _isViewLocked = !_isViewLocked;
  // 透過 window 呼叫 controls.js 暴露的 setViewLock（若存在）
  if (typeof window.setViewLock === 'function') {
    window.setViewLock(_isViewLocked);
  } else {
    // fallback：直接操作 controls
    const controls = window.__controls;
    if (controls) {
      controls.enabled = !_isViewLocked;
      if (_isViewLocked && typeof window.setCameraView === 'function') {
        window.setCameraView('top');
      }
    }
    const btn = document.getElementById('btn-view-lock');
    if (btn) {
      btn.classList.toggle('active', _isViewLocked);
      btn.textContent = _isViewLocked ? '🔓 解除鎖定' : '🔒 鎖定俯瞰';
    }
  }
}

// v0.5 3B：綁定視角鎖定按鈕
function ensureViewLockBound() {
  const btn = document.getElementById('btn-view-lock');
  if (!btn || btn.dataset.bound === '1') return;
  btn.dataset.bound = '1';
  btn.addEventListener('click', toggleViewLock);
}

// ========== 更新拍數資訊 ==========
export function updateShotInfo() {
  const state = getState();
  const infoText = document.getElementById('shot-info-text');
  if (infoText) {
    infoText.textContent = `${state.currentShot} / ${state.shots.length - 1}`;
  }
}

// ========== 更新 HUD ==========
export function updateHUD() {
  const state = getState();
  const hud = document.getElementById('hud');
  if (hud) {
    hud.textContent = `📊 共 ${state.shots.length - 1} 拍`;
  }
}

// ========== 系統提示（寫入頂部 topbar） ==========
export function updateSystemPrompt(message, type) {
  const el = document.getElementById('topbar-prompt');
  if (!el) return;
  const color = type === 'warn' ? '#ff8a80' : (type === 'ok' ? '#81c784' : '#90caf9');
  el.innerHTML = `<span style="font-size:11px; color:${color}; padding:2px 8px; white-space:nowrap;">${message}</span>`;
}

// ========== v0.5：參數區塊的禁用狀態 ==========
// 未吸附（hitPoint 為 null）：速度/姿態/高度可設，球路/頂點鎖
// 已吸附（hitPoint 有值）：球路/頂點解鎖
function getParamLockState(shot) {
  if (!shot || shot.isSetup) {
    return { lockedAll: false, canEditSpeedStanceLevel: true, canEditArcApex: true };
  }
  // v0.5：第 1 拍（發球）無攔截點，球路/頂點直接解鎖
  const idx = getShots().indexOf(shot);
  if (idx === 1) {
    return { lockedAll: false, canEditSpeedStanceLevel: true, canEditArcApex: true };
  }
  // 未吸附攔截點：速度/姿態/高度可設（第一步），球路/頂點鎖
  if (shot.pendingTo || !shot.hitPoint) {
    return { lockedAll: false, canEditSpeedStanceLevel: true, canEditArcApex: false };
  }
  // 已吸附（黃色軌跡產生）：球路/頂點解鎖
  return { lockedAll: false, canEditSpeedStanceLevel: true, canEditArcApex: true };
}

// ========== 分區渲染：拍次管理 ==========
function renderShotManagement(shot) {
  // 確保視角鎖定按鈕已綁定（fallback）
  ensureViewLockBound();

  // 按鈕已在 HTML 中，這裡只需更新拍序與視角鎖定按鈕狀態
  const state = getState();
  const infoText = document.getElementById('shot-info-text');
  if (infoText) {
    infoText.textContent = `${state.currentShot} / ${state.shots.length - 1}`;
  }
}

// ========== 分區渲染：移動速度（v0.5 修復問題 2：單列） ==========
function renderMoveSpeed(shot) {
  const el = document.getElementById('move-speed-content');
  if (!el) return;
  if (shot.isSetup || getState().currentShot === 1) {
    el.innerHTML = `<div style="font-size:11px; color:#78909c;">—（本拍不設移動速度）</div>`;
    return;
  }
  const lock = getParamLockState(shot);
  const mover = shot.mover || '?';
  let val = shot.moveSpeed;
  // v0.5：未吸附時（hitPoint 為 null），即時算速度 = dist(實體位置, 半透明位置) / 上一拍飛行時間
  if (!shot.hitPoint) {
    const shots = getShots();
    const idx = shots.indexOf(shot);
    const prevShot = idx > 0 ? shots[idx - 1] : null;
    const players = getPlayers(getState().mode);
    const moverId = (players[shot.mover] || [])[0];
    if (moverId) {
      const realPos = prevShot?.previewPositions?.[moverId]
        || prevShot?.players?.[moverId]
        || shot.players?.[moverId];
      const ghostPos = shot.previewPositions?.[moverId];
      const flightTime = prevShot ? getFullDuration(prevShot) : 1.0;
      if (realPos && ghostPos && flightTime > 0) {
        const dist = Math.hypot(ghostPos.x - realPos.x, ghostPos.z - realPos.z);
        val = parseFloat((dist / flightTime).toFixed(2));
      }
    }
  }
  const display = val === null || val === undefined ? '待設定' : val.toFixed(2) + ' m/s';
  const dec = val === null ? SPEED_BASELINE.NORMAL_MIN : (val - 0.1).toFixed(2);
  const inc = val === null ? SPEED_BASELINE.NORMAL_MIN + 0.1 : (val + 0.1).toFixed(2);
  el.innerHTML = `
    <div class="param-row" style="margin-bottom:0;">
      <label style="width:auto;min-width:72px;font-size:11px;color:var(--text-accent);">⚡ 移動速度</label>
      <span style="font-size:11px;color:var(--text-secondary);min-width:36px;">${mover}隊</span>
      <div class="slider-container" style="flex:1;">
        <button class="step-btn" onclick="window.__setMoveSpeed(${dec})" ${lock.canEditSpeedStanceLevel ? '' : 'disabled'}>−</button>
        <span class="slider-val" style="flex:1;text-align:center;font-size:11px;">${display}</span>
        <button class="step-btn" onclick="window.__setMoveSpeed(${inc})" ${lock.canEditSpeedStanceLevel ? '' : 'disabled'}>+</button>
      </div>
    </div>
  `;
}

// ========== 分區渲染：擊球姿態（v0.5 修復問題 2：單列） ==========
function renderStance(shot) {
  const el = document.getElementById('stance-content');
  if (!el) return;
  if (shot.isSetup) { el.innerHTML = ''; return; }
  const lock = getParamLockState(shot);
  el.innerHTML = `
    <div class="param-row" style="margin-bottom:0;">
      <label style="width:auto;min-width:72px;font-size:11px;color:var(--text-accent);">🏸 擊球姿態</label>
      <div class="param-btns" style="flex:1;gap:4px;">
        <button class="${shot.forehand ? 'active' : ''}" onclick="window.__serveForehand(true)" ${lock.canEditSpeedStanceLevel ? '' : 'disabled'}>正手</button>
        <button class="${!shot.forehand ? 'active' : ''}" onclick="window.__serveForehand(false)" ${lock.canEditSpeedStanceLevel ? '' : 'disabled'}>反手</button>
      </div>
    </div>
  `;
}

// ========== 分區渲染：擊球高度（v0.5 修復問題 2：兩排，實際高度靠右） ==========
function renderHitLevel(shot) {
  const el = document.getElementById('hit-level-content');
  if (!el) return;
  if (shot.isSetup) { el.innerHTML = ''; return; }
  const state = getState();
  const isFirstShot = state.currentShot === 1;
  const lock = getParamLockState(shot);
  const levelDisabled = isFirstShot || !lock.canEditSpeedStanceLevel;
  // 按鈕為用戶主動選的攔截帶位（未選時預設低位）；系統據此只列該 level 的攔截點
  const band = shot.hitLevelOverride ? (shot.hitLevel || 'low') : 'low';
  // 已吸附時仍顯示實際高度
  const selectedIp = shot.hitPoint || shot.interceptPoints?.[shot.selectedInterceptIndex];
  const actualHeight = selectedIp ? selectedIp.height.toFixed(2) : '無攔截';
  el.innerHTML = `
    <div class="param-row" style="margin-bottom:4px;justify-content:space-between;">
      <label style="width:auto;font-size:11px;color:var(--text-accent);">📏 擊球高度</label>
      <span style="font-size:10px;color:var(--text-muted);">${isFirstShot ? '🔒 第1拍固定低位發球 (1.15m)' : '實際高度：' + actualHeight + 'm'}</span>
    </div>
    <div class="param-row" style="margin-bottom:0;">
      <div class="param-btns" style="flex:1;">
        <button class="${band === 'high' ? 'active' : ''}" onclick="window.__setHitLevel('high')" ${levelDisabled ? 'disabled' : ''}>高位</button>
        <button class="${band === 'mid' ? 'active' : ''}" onclick="window.__setHitLevel('mid')" ${levelDisabled ? 'disabled' : ''}>中位</button>
        <button class="${band === 'low' ? 'active' : ''}" onclick="window.__setHitLevel('low')" ${levelDisabled ? 'disabled' : ''}>低位</button>
      </div>
    </div>
  `;
}

// ========== 分區渲染：球路類型 ==========
function renderArcType(shot) {
  const el = document.getElementById('arc-type-content');
  if (!el) return;

  if (shot.isSetup) {
    el.innerHTML = '';
    return;
  }

  const lock = getParamLockState(shot);
  const arcDisabled = !lock.canEditArcApex;

  // v0.5 階段5：非高位時快壓/輕壓按鈕顯示但 disabled，高位時可點
  const selectedIp = shot.hitPoint || shot.interceptPoints?.[shot.selectedInterceptIndex];
  const currentLevel = selectedIp ? selectedIp.level : shot.hitLevel;
  const pressDisabled = currentLevel !== 'high';

  el.innerHTML = `
    <div class="param-row">
      <div class="param-btns" style="flex:1;">
        <button class="${shot.arcType === 'high_arc' ? 'active' : ''}" onclick="window.setArcType('high_arc')" ${arcDisabled ? 'disabled' : ''}>高球</button>
        <button class="${shot.arcType === 'mid_high_arc' ? 'active' : ''}" onclick="window.setArcType('mid_high_arc')" ${arcDisabled ? 'disabled' : ''}>平高</button>
        <button class="${shot.arcType === 'low_flat_arc' ? 'active' : ''}" onclick="window.setArcType('low_flat_arc')" ${arcDisabled ? 'disabled' : ''}>平球</button>
        <button class="${shot.arcType === 'fast_press' ? 'active' : ''}" onclick="window.setArcType('fast_press')" ${(pressDisabled || arcDisabled) ? 'disabled' : ''}>快壓</button>
        <button class="${shot.arcType === 'soft_press' ? 'active' : ''}" onclick="window.setArcType('soft_press')" ${(pressDisabled || arcDisabled) ? 'disabled' : ''}>輕壓</button>
      </div>
    </div>
  `;
}

// ========== 分區渲染：頂點高度 ==========
function renderApexHeight(shot) {
  const el = document.getElementById('apex-height-content');
  if (!el) return;

  if (shot.isSetup) {
    el.innerHTML = '';
    return;
  }

  const lock = getParamLockState(shot);
  const isPress = shot.arcType === 'fast_press' || shot.arcType === 'soft_press';
  const apexDisabled = isPress || !lock.canEditArcApex;

  el.innerHTML = `
    <div class="param-row">
      <label>頂點高度：</label>
      <div class="slider-container">
        <button class="step-btn" onclick="window.adjustApexHeight(-0.1)" ${apexDisabled ? 'disabled' : ''}>−</button>
        <input type="range" min="1.2" max="8.0" step="0.1" value="${shot.apexHeight.toFixed(1)}" oninput="window.setApexHeight(parseFloat(this.value))" ${apexDisabled ? 'disabled' : ''} style="flex:1;">
        <button class="step-btn" onclick="window.adjustApexHeight(0.1)" ${apexDisabled ? 'disabled' : ''}>+</button>
        <span class="slider-val" style="min-width:44px;">${shot.apexHeight.toFixed(1)}m ${isPress ? '🔒' : ''}</span>
      </div>
    </div>
  `;
}

// ========== 分區渲染：頂點位置 ==========
function renderApexPos(shot) {
  const el = document.getElementById('apex-pos-content');
  if (!el) return;

  if (shot.isSetup) {
    el.innerHTML = '';
    return;
  }

  const lock = getParamLockState(shot);
  const isPress = shot.arcType === 'fast_press' || shot.arcType === 'soft_press';
  const apexDisabled = isPress || !lock.canEditArcApex;

  el.innerHTML = `
    <div class="param-row">
      <label>頂點位置：</label>
      <div class="slider-container">
        <button class="step-btn" onclick="window.adjustApexPos(-0.05)" ${apexDisabled ? 'disabled' : ''}>−</button>
        <input type="range" min="0.05" max="0.95" step="0.05" value="${shot.apexPos.toFixed(2)}" oninput="window.setApexPos(parseFloat(this.value))" ${apexDisabled ? 'disabled' : ''} style="flex:1;">
        <button class="step-btn" onclick="window.adjustApexPos(0.05)" ${apexDisabled ? 'disabled' : ''}>+</button>
        <span class="slider-val" style="min-width:44px;">${Math.round(shot.apexPos * 100)}% ${isPress ? '🔒' : ''}</span>
      </div>
    </div>
  `;
}

// ========== 分區渲染：回動速度（v0.5 修復問題 2：單列） ==========
function renderRecoverSpeed(shot) {
  const el = document.getElementById('recover-speed-content');
  if (!el) return;
  if (shot.isSetup || getState().currentShot === 1) {
    el.innerHTML = `<div style="font-size:11px; color:#78909c;">—（本拍不設回動速度）</div>`;
    return;
  }
  const recoverer = shot.recoverer || '?';
  const val = shot.recoverSpeed;
  const display = val === null || val === undefined ? '待設定' : val.toFixed(2) + ' m/s';
  const dec = val === null ? SPEED_BASELINE.NORMAL_MIN : (val - 0.1).toFixed(2);
  const inc = val === null ? SPEED_BASELINE.NORMAL_MIN + 0.1 : (val + 0.1).toFixed(2);
  el.innerHTML = `
    <div class="param-row" style="margin-bottom:0;">
      <label style="width:auto;min-width:72px;font-size:11px;color:var(--text-accent);">🔄 回動速度</label>
      <span style="font-size:11px;color:var(--text-secondary);min-width:36px;">${recoverer}隊</span>
      <div class="slider-container" style="flex:1;">
        <button class="step-btn" onclick="window.__setRecoverSpeed(${dec})">−</button>
        <span class="slider-val" style="flex:1;text-align:center;font-size:11px;">${display}</span>
        <button class="step-btn" onclick="window.__setRecoverSpeed(${inc})">+</button>
      </div>
    </div>
  `;
}

// ========== 物理診斷（寫入參數控制台標題右側） ==========
function renderDiagInline(shot) {
  const el = document.getElementById('param-diag-inline');
  if (!el) return;
  if (shot.isSetup) {
    el.innerHTML = `<span class="physics-diag ok">調整發接發站位</span>`;
    return;
  }
  const state = getState();
  const shots = getShots();
  const diag = checkPhysics(shot, shots, state.mode);
  el.innerHTML = `<span class="physics-diag ${diag.type}">${diag.msg}</span>`;
}

// ========== 五項數據（寫入參數控制台最下方） ==========
function renderStatsFooter(shot) {
  const el = document.getElementById('param-stats-footer');
  if (!el) return;
  if (shot.isSetup) {
    el.innerHTML = `<div style="font-size:11px; color:#78909c;">—（設定拍不統計）</div>`;
    return;
  }
  const state = getState();
  const shots = getShots();
  const diag = checkPhysics(shot, shots, state.mode);

  if (!diag.stats) {
    el.innerHTML = `<div style="font-size:11px; color:#78909c;">—（無數據）</div>`;
    return;
  }
  const s = diag.stats;
  const netVal = (s.netClearance !== undefined && s.netClearance < 50) ? s.netClearance.toFixed(2) + ' m' : '—';
  el.innerHTML = `
    <div class="stats-grid">
      <div>🎯 初速：<strong style="color:#ffd54f;">${s.initialSpeed}</strong> km/h</div>
      <div>📊 均速：<strong style="color:#ffd54f;">${s.averageSpeed}</strong> km/h</div>
      <div>📏 距離：<strong style="color:#90caf9;">${s.flightDistance.toFixed(1)}</strong> m</div>
      <div>⏱ 時間：<strong style="color:#90caf9;">${s.flightTime.toFixed(2)}</strong> s</div>
      <div>🌐 過網：<strong style="color:#90caf9;">${netVal}</strong></div>
    </div>
  `;
}

// ========== 更新參數面板（分區渲染） ==========
export function updateParamPanel() {
  const state = getState();
  const shot = getCurrentShot();

  if (state.appMode === 'free') {
    return;
  }

  if (!shot) return;

  renderSideProfile(shot);

  // setup 拍：只渲染拍次管理與物理診斷
  if (shot.isSetup) {
    renderShotManagement(shot);
    document.getElementById('move-speed-content').innerHTML = `<div style="font-size:11px; color:#78909c;">—（設定拍不設速度）</div>`;
    document.getElementById('stance-content').innerHTML = '';
    document.getElementById('hit-level-content').innerHTML = '';
    document.getElementById('arc-type-content').innerHTML = '';
    document.getElementById('apex-height-content').innerHTML = '';
    document.getElementById('apex-pos-content').innerHTML = '';
    document.getElementById('recover-speed-content').innerHTML = `<div style="font-size:11px; color:#78909c;">—（設定拍不設速度）</div>`;
    renderDiagInline(shot);
    renderStatsFooter(shot);
    return;
  }

  renderShotManagement(shot);
  renderMoveSpeed(shot);
  renderStance(shot);
  renderHitLevel(shot);
  renderArcType(shot);
  renderApexHeight(shot);
  renderApexPos(shot);
  renderRecoverSpeed(shot);
  renderDiagInline(shot);
  renderStatsFooter(shot);
}
