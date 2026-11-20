import { COURT } from '../config/constants.js';
import { getState, getCurrentShot, getShots, getCurrentIndex } from '../core/state.js';
import { m2px, px2m, render2D } from './renderer.js';
import { sync3DPositions, refresh3DShotView } from '../3d/entities.js';
import { updateParamPanel } from '../ui/panels.js';
import { renderSideProfile, sideZYToCanvas } from './sideprofile.js';
import { computeMoveSpeed } from '../core/physics.js';
import { getPlayers } from '../models/player.js';

// 側視圖拖曳狀態（v0.5：命中紅點 → 吸附最近藍點）
let sideDrag = null;          // { shot, prevShot, isHitPoint }
const SIDE_SNAP_PX = 8;       // 紅點命中門檻（像素）

// ========== 2D 手繪板互動（v0.5 3C-2：僅手繪模式）==========
// 腳本模式的拖曳球員、點擊落點、端點拖曳、長按/右鍵重疊選單皆已移除，
// 戰術編輯（球員/球/攔截點）一律在 3D 場景進行（js/3d/interactions.js）。
// 本檔只保留：鉛筆、橡皮、選擇（拖動球員參考點，同步 3D）。

let isDragging = false;

function getCanvasMousePos(e) {
  const canvas = document.getElementById('court2d');
  const rect = canvas.getBoundingClientRect();
  const clientX = e.touches ? e.touches[0].clientX : e.clientX;
  const clientY = e.touches ? e.touches[0].clientY : e.clientY;
  return {
    x: (clientX - rect.left) * (canvas.width / rect.width),
    y: (clientY - rect.top) * (canvas.height / rect.height)
  };
}

// 命中測試：僅球員參考點
function getHitTarget(mPx) {
  const shot = getCurrentShot();
  if (!shot || !shot.players) return [];

  const hits = [];
  Object.entries(shot.players).forEach(([id, pos]) => {
    const pPx = m2px(pos.x, pos.z);
    const dP = Math.hypot(mPx.x - pPx.x, mPx.y - pPx.y);
    if (dP <= 22) {
      hits.push({ type: 'player', id: id, dist: dP, label: `球員 ${id}` });
    }
  });
  hits.sort((a, b) => a.dist - b.dist);
  return hits;
}

function selectAndStartDrag(target) {
  const state = getState();
  state.selected = target;
  isDragging = true;
  render2D();
  updateParamPanel();
}

// ===== 處理 Pointer Down =====
function handlePointerDown(e) {
  const state = getState();

  // v0.5 3C-2：2D 僅手繪模式可互動
  if (state.appMode !== 'free') return;

  const mPx = getCanvasMousePos(e);
  const tool = state.freeDraw.tool;

  if (tool === 'pencil') {
    const mPos = px2m(mPx.x, mPx.y);
    state.freeDraw.currentPath = {
      color: state.freeDraw.color,
      width: state.freeDraw.lineWidth || 3,
      points: [{ x: mPos.x, z: mPos.z }]
    };
    isDragging = true;
  } else if (tool === 'select') {
    const hits = getHitTarget(mPx);
    if (hits.length > 0) {
      selectAndStartDrag(hits[0]);
    } else {
      state.selected = null;
      render2D();
      updateParamPanel();
    }
  } else if (tool === 'eraser') {
    const mPos = px2m(mPx.x, mPx.y);
    const paths = state.freeDraw.paths;
    const eraseRadius = 0.3;
    let erased = false;
    for (let i = paths.length - 1; i >= 0; i--) {
      const path = paths[i];
      if (!path.points || path.points.length === 0) continue;
      const shouldErase = path.points.some(p => {
        const dist = Math.hypot(p.x - mPos.x, p.z - mPos.z);
        return dist < eraseRadius;
      });
      if (shouldErase) {
        paths.splice(i, 1);
        erased = true;
      }
    }
    if (erased) render2D();
  }
}

// ===== 處理 Pointer Move =====
function handlePointerMove(e) {
  if (!isDragging) return;

  const state = getState();
  if (state.appMode !== 'free') return;

  const mPx = getCanvasMousePos(e);
  const mPos = px2m(mPx.x, mPx.y);
  const shot = getCurrentShot();

  // 鉛筆續畫
  if (state.freeDraw.currentPath) {
    state.freeDraw.currentPath.points.push({ x: mPos.x, z: mPos.z });
    render2D();
    return;
  }

  // 選擇工具：拖動球員參考點（同步 3D 實體）
  if (state.selected && state.selected.type === 'player' && shot) {
    const clampedX = Math.max(-COURT.width_d / 2 - 0.5, Math.min(COURT.width_d / 2 + 0.5, mPos.x));
    const clampedZ = Math.max(-COURT.length / 2 - 0.5, Math.min(COURT.length / 2 + 0.5, mPos.z));
    shot.players[state.selected.id].x = clampedX;
    shot.players[state.selected.id].z = clampedZ;
    render2D();
    sync3DPositions();
    updateParamPanel();
  }
}

// ===== 處理 Pointer Up =====
function handlePointerUp() {
  const state = getState();

  if (state.appMode === 'free' && state.freeDraw.currentPath) {
    if (state.freeDraw.currentPath.points.length > 1) {
      state.freeDraw.paths.push(state.freeDraw.currentPath);
      state.freeDraw.redoPaths = [];
    }
    state.freeDraw.currentPath = null;
    render2D();
  }

  isDragging = false;
}

// ===== v0.5 修復問題 4-3：側視圖擊球點微調（紅點拖曳吸附藍點） =====

function getSideCanvasPos(e) {
  const canvas = document.getElementById('sideArcCanvas');
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const clientX = e.touches ? e.touches[0].clientX : e.clientX;
  const clientY = e.touches ? e.touches[0].clientY : e.clientY;
  return {
    x: (clientX - rect.left) * (canvas.width / rect.width),
    y: (clientY - rect.top) * (canvas.height / rect.height)
  };
}

function handleSidePointerDown(e) {
  const state = getState();
  if (state.appMode === 'free' || state.playing) return;

  const shots = getShots();
  const idx = getCurrentIndex();
  const shot = shots[idx];
  const prevShot = (idx >= 1) ? shots[idx - 1] : null;
  if (!shot || !prevShot || prevShot.isSetup || prevShot.pendingTo) return;
  if (!shot.hitPoint || shot.hitPoint.t === undefined) return;
  if (!prevShot.interceptPoints || prevShot.interceptPoints.length === 0) return;

  const mPx = getSideCanvasPos(e);
  if (!mPx) return;

  // v0.5：命中紅點（當前拍擊球點）
  const hpPx = sideZYToCanvas(shot.hitPoint.z, shot.hitPoint.y);
  if (!hpPx) return;
  const d = Math.hypot(mPx.x - hpPx.x, mPx.y - hpPx.y);
  if (d > SIDE_SNAP_PX) return;

  sideDrag = { shot, prevShot, isHitPoint: true };
  e.preventDefault();
}

function handleSidePointerMove(e) {
  if (!sideDrag) return;
  const { shot, prevShot } = sideDrag;

  const mPx = getSideCanvasPos(e);
  if (!mPx) return;

  // v0.5：找最近的 reachable 藍點（prevShot.interceptPoints）
  let best = null;
  prevShot.interceptPoints.forEach((ip, i) => {
    if (!ip.reachable) return;
    const pPx = sideZYToCanvas(ip.pt.z, ip.pt.y);
    if (!pPx) return;
    const d = Math.hypot(mPx.x - pPx.x, mPx.y - pPx.y);
    if (!best || d < best.d) best = { i, ip, d };
  });
  if (!best) return;

  const ip = best.ip;

  // ① 同步當前拍擊球點（不動 prevShot.interceptPoints）
  shot.ballFrom = { x: ip.pt.x, y: ip.pt.y, z: ip.pt.z };
  shot.selectedInterceptIndex = best.i;
  shot.hitPoint = {
    x: ip.pt.x, y: ip.pt.y, z: ip.pt.z,
    t: ip.t, height: ip.height, level: ip.level,
    moveSpeed: ip.moveSpeed, reachable: ip.reachable
  };
  shot.interception = { pt: { x: ip.pt.x, y: ip.pt.y, z: ip.pt.z }, t: ip.t, height: ip.height };
  shot.hitLevel = ip.level;

  // ② 重算 shot.moveSpeed（= dist(移動方起點, 攔截點) / 球到達時間）
  const state = getState();
  const players = getPlayers(state.mode);
  const moverId = (players[shot.mover] || [])[0];
  const moverStart = moverId
    ? (prevShot.previewPositions?.[moverId] || shot.players?.[moverId] || prevShot.players?.[moverId])
    : null;
  if (moverStart && ip.time > 0) {
    ip.moveSpeed = parseFloat(computeMoveSpeed(moverStart, ip.pt, ip.time).toFixed(2));
  }
  shot.moveSpeed = ip.moveSpeed;
  if (moverId && shot.players[moverId]) shot.players[moverId].speed = ip.moveSpeed;
  if (moverId && shot.previewPositions) {
    shot.previewPositions[moverId] = { x: ip.pt.x, z: ip.pt.z };
  }

  // ③ 更新 hitPoint 的 moveSpeed 欄位（用重算後的值）
  shot.hitPoint.moveSpeed = ip.moveSpeed;

  renderSideProfile(shot);
  e.preventDefault();
}

function handleSidePointerUp() {
  if (!sideDrag) return;
  const { shot } = sideDrag;
  sideDrag = null;
  sync3DPositions();
  refresh3DShotView(shot);
  updateParamPanel();
  renderSideProfile(shot);
}

// ===== 事件綁定 =====
export function initInteractions() {
  const canvas = document.getElementById('court2d');

  canvas.addEventListener('mousedown', (e) => {
    e.preventDefault();
    handlePointerDown(e);
  });

  canvas.addEventListener('mousemove', (e) => {
    e.preventDefault();
    handlePointerMove(e);
  });

  window.addEventListener('mouseup', () => {
    handlePointerUp();
  });

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
  });

  canvas.addEventListener('touchstart', (e) => {
    e.preventDefault();
    handlePointerDown(e);
  }, { passive: false });

  canvas.addEventListener('touchmove', (e) => {
    e.preventDefault();
    handlePointerMove(e);
  }, { passive: false });

  window.addEventListener('touchend', () => {
    handlePointerUp();
  });

  // v0.5 修復問題 4-3：側視圖擊球點微調（mousedown 命中紅點 → 拖曳吸附藍點 → 放開同步 3D）
  const sideCanvas = document.getElementById('sideArcCanvas');
  if (sideCanvas) {
    sideCanvas.addEventListener('mousedown', handleSidePointerDown);
    sideCanvas.addEventListener('touchstart', handleSidePointerDown, { passive: false });
    window.addEventListener('mousemove', handleSidePointerMove);
    window.addEventListener('touchmove', handleSidePointerMove, { passive: false });
    window.addEventListener('mouseup', handleSidePointerUp);
    window.addEventListener('touchend', handleSidePointerUp);
  }
}
