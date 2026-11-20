// js/3d/interactions.js
// v0.5 3C-1：3D 場景互動（Raycaster、拖曳、點選、吸附、系統提示）

import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.147.0/build/three.module.js';
import { getCamera, getRenderer, getControls } from './scene.js';
import { isViewLocked } from './controls.js';
import { getState, getCurrentShot, getShots, getCurrentIndex } from '../core/state.js';
import { generateInterceptPoints } from '../core/physics.js';
import { getPlayers } from '../models/player.js';
import {
  sync3DPositions,
  getPlayerMeshes,
  getShuttleMesh,
  getLandingShuttleMesh,
  refresh3DShotView,
  highlightInterceptRings,
  setBallSelected
} from './entities.js';
import { render2D } from '../2d/renderer.js';
import { renderSideProfile } from '../2d/sideprofile.js';
import { updateParamPanel, updateSystemPrompt } from '../ui/panels.js';
import { updateLog } from '../ui/logs.js';
import { autoMatchShotProperties, recalculateRecoverSpeed, cascadeBallPositions } from '../models/shot.js';
import { COURT, LIMITS, SPEED_BASELINE } from '../config/constants.js';

let raycaster = null;
let pointer = null;
let isDragging = false;
let dragTarget = null;            // { kind:'real'|'preview', id }
let pendingGroundClick = false;   // 區分「點擊地面」與「拖曳旋轉視角」
let downClientX = 0;
let downClientY = 0;
let ballPickMode = false;         // 選中球後，下一擊地面改變終點
let controlsWereEnabled = true;
let serveHighlightId = null;      // 第 1 拍高亮的發球球員
let dragMoved = false;            // 本次拖曳是否真的移動過（區分單純點擊）

const SNAP_RADIUS = 0.2;
const CLICK_THRESHOLD_PX = 6;

// ========== 初始化 ==========

export function init3DInteractions() {
  const renderer = getRenderer();
  if (!renderer) return;
  const canvas = renderer.domElement;

  raycaster = new THREE.Raycaster();
  pointer = new THREE.Vector2();

  canvas.addEventListener('mousedown', handlePointerDown);
  window.addEventListener('mousemove', handlePointerMove);
  window.addEventListener('mouseup', handlePointerUp);
  canvas.addEventListener('touchstart', handlePointerDown, { passive: false });
  window.addEventListener('touchmove', handlePointerMove, { passive: false });
  window.addEventListener('touchend', handlePointerUp);
  canvas.addEventListener('contextmenu', e => e.preventDefault());
}

// ========== 坐標與拾取 ==========

function updatePointer(e) {
  const renderer = getRenderer();
  const rect = renderer.domElement.getBoundingClientRect();
  const clientX = e.touches ? e.touches[0].clientX : e.clientX;
  const clientY = e.touches ? e.touches[0].clientY : e.clientY;
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  return { clientX, clientY };
}

function pickGround() {
  raycaster.setFromCamera(pointer, getCamera());
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const point = new THREE.Vector3();
  return raycaster.ray.intersectPlane(groundPlane, point) ? point : null;
}

function pickPlayer() {
  raycaster.setFromCamera(pointer, getCamera());
  const targets = [
    ...Object.values(getPlayerMeshes()),
    ...Object.values(window.__previewMeshes || {})
  ];
  const intersects = raycaster.intersectObjects(targets, true);
  if (intersects.length === 0) return null;

  let obj = intersects[0].object;
  while (obj && !obj.userData.playerId) obj = obj.parent;
  if (obj && obj.userData.playerId) {
    return { id: obj.userData.playerId, kind: obj.userData.kind || 'real' };
  }
  return null;
}

function pickShuttle() {
  // v0.5 第一步：擊球點的球 + 當前拍落點的羽毛球物件，皆可選中
  const targets = [getShuttleMesh(), getLandingShuttleMesh()]
    .filter(m => m && m.visible);
  if (targets.length === 0) return false;
  raycaster.setFromCamera(pointer, getCamera());
  return raycaster.intersectObjects(targets, true).length > 0;
}

function findNearestInterceptPoint(worldX, worldZ, interceptPoints, level) {
  if (!interceptPoints || interceptPoints.length === 0) return null;
  let nearest = null;
  let minDist = SNAP_RADIUS;
  interceptPoints.forEach((ip, idx) => {
    if (!ip.reachable) return;
    // v0.5 第二步：只吸附所選 level 的攔截點
    if (level && ip.level !== level) return;
    const d = Math.hypot(worldX - ip.pt.x, worldZ - ip.pt.z);
    if (d < minDist) {
      minDist = d;
      nearest = { idx, ip, dist: d };
    }
  });
  return nearest;
}

// ========== 場地約束 ==========

function clampToCourt(x, z) {
  return {
    x: Math.max(-COURT.width_d / 2, Math.min(COURT.width_d / 2, x)),
    z: Math.max(-COURT.length / 2, Math.min(COURT.length / 2, z))
  };
}

function clampToOwnHalf(team, x, z) {
  const c = clampToCourt(x, z);
  c.z = team === 'A' ? Math.max(0, c.z) : Math.min(0, c.z);
  return c;
}

// 球終點必須在擊球方（mover）的對方半場
function isEndpointOnOpponentHalf(shot, z) {
  return shot.mover === 'A' ? z <= -0.05 : z >= 0.05;
}

// ========== 3D 選擇彈窗（球與球員重疊時） ==========
// 3D 場景使用 fixed 定位彈窗 #popup-3d-select（不依附 2D 抽屜）。

function hide3DPopup() {
  const old = document.getElementById('popup-3d-select');
  if (old) old.remove();
}

function show3DPopup(clientX, clientY, options) {
  hide3DPopup();
  const div = document.createElement('div');
  div.id = 'popup-3d-select';
  div.style.cssText = [
    'position:fixed', 'z-index:10000',
    'background:#1e3a5f', 'border:1px solid #2a4a73', 'border-radius:6px',
    'padding:6px', 'min-width:120px',
    'box-shadow:0 4px 14px rgba(0,0,0,0.5)',
    `left:${Math.min(clientX + 12, window.innerWidth - 150)}px`,
    `top:${Math.min(clientY, window.innerHeight - 110)}px`
  ].join(';');

  const title = document.createElement('div');
  title.textContent = '選擇物件';
  title.style.cssText = 'font-size:11px;color:#90caf9;padding:2px 4px 6px;';
  div.appendChild(title);

  options.forEach(opt => {
    const btn = document.createElement('button');
    btn.textContent = opt.label;
    btn.style.cssText =
      'display:block;text-align:left;padding:6px 10px;font-size:12px;background:#24405f;color:#e6e6e6;' +
      'border:1px solid #2a4a73;border-radius:4px;cursor:pointer;width:100%;margin-top:3px;';
    btn.onmouseover = () => { btn.style.background = '#f57c00'; };
    btn.onmouseout = () => { btn.style.background = '#24405f'; };
    btn.onclick = (ev) => {
      ev.stopPropagation();
      hide3DPopup();
      opt.action();
    };
    div.appendChild(btn);
  });

  document.body.appendChild(div);
  setTimeout(() => {
    document.addEventListener('mousedown', function outside(e) {
      if (!div.contains(e.target)) {
        hide3DPopup();
        document.removeEventListener('mousedown', outside);
      }
    });
  }, 0);
}

// ========== 發球球員高亮 ==========

function setServeHighlight(mesh, on) {
  if (!mesh) return;
  mesh.traverse(obj => {
    if (obj.isMesh && obj.material && obj.material.emissive) {
      obj.material.emissive.setHex(on ? 0x1565c0 : 0x000000);
      obj.material.emissiveIntensity = on ? 0.6 : 0;
    }
  });
}

function clearServeHighlight() {
  if (!serveHighlightId) return;
  setServeHighlight(getPlayerMeshes()[serveHighlightId], false);
  serveHighlightId = null;
}

// ========== Pointer Down ==========

function handlePointerDown(e) {
  if (e.type === 'mousedown' && e.button !== 0) return;
  const state = getState();
  if (state.appMode === 'free' || state.playing) return;
  const shot = getCurrentShot();
  if (!shot) return;

  const { clientX, clientY } = updatePointer(e);

  // v0.5 階段5：未鎖定視角 → 僅可旋轉檢視，所有編輯操作停用
  if (!isViewLocked()) {
    if (pickPlayer() || pickShuttle()) {
      updateSystemPrompt('請先鎖定視角才能編輯', 'warn');
    }
    return;
  }

  e.preventDefault();
  hide3DPopup();
  downClientX = clientX;
  downClientY = clientY;

  let playerHit = pickPlayer();
  const shuttleHit = pickShuttle();

  // v0.5 第一步修正（路徑一）：等待落點階段，回動方半透明球員不接管點擊，
  // 讓點擊穿透到地面以設定球終點（ghost 站位常落在落點熱區，會吞掉地面點擊）
  if (playerHit && playerHit.kind === 'preview' && getCurrentIndex() >= 2) {
    const team = playerHit.id.startsWith('A') ? 'A' : 'B';
    if (team === shot.mover && !shot.ballFrom) {
      // 移動方尚未吸附：維持拖曳吸附
    } else if (team === shot.recoverer && shot.ballFrom && !shot.endpointConfirmed) {
      playerHit = null;
    }
  }

  if (playerHit && shuttleHit) {
    show3DPopup(clientX, clientY, [
      { label: '球員', action: () => beginPlayerAction(playerHit) },
      { label: '球', action: () => beginBallPick(shot) }
    ]);
    return;
  }

  if (playerHit) {
    beginPlayerAction(playerHit);
    return;
  }

  if (shuttleHit) {
    beginBallPick(shot);
    return;
  }

  // 地面：延到 pointerup 並判斷是否為單純點擊（避免與旋轉視角衝突）
  pendingGroundClick = true;
}

function beginPlayerAction(playerHit) {
  const shot = getCurrentShot();
  const idx = getCurrentIndex();

  if (idx === 0) {
    // 設定拍：所有實體球員可拖曳調整站位
    if (playerHit.kind !== 'real') return;
    startDrag(playerHit.id, 'real');
    return;
  }

  if (idx === 1) {
    // v0.5 階段5：點選發球方（mover）球員 → 選為發球員並可拖曳，球起點跟著他
    if (playerHit.id.startsWith(shot.mover)) {
      if (playerHit.kind !== 'real') return;
      const p = shot.players[playerHit.id];
      if (!p) return;
      if (shot.pendingTo) {
        shot.ballFrom = { x: p.x, y: LIMITS.serveHeight, z: p.z };
        clearServeHighlight();
        serveHighlightId = playerHit.id;
        setServeHighlight(getPlayerMeshes()[playerHit.id], true);
        render2D();
        sync3DPositions();
        updateSystemPrompt('發球起點已選定（跟隨發球員），請點選對方半場設定落點', 'info');
      } else {
        updateSystemPrompt('拖曳發球員可調整站位，球起點跟著他', 'info');
      }
      startDrag(playerHit.id, 'real');
      return;
    }
    // 接球方（recoverer）球員可拖曳設定站位
    if (playerHit.kind === 'real' && playerHit.id.startsWith(shot.recoverer)) {
      startDrag(playerHit.id, 'real');
      return;
    }
    updateSystemPrompt('第 1 拍僅可拖曳接球方球員設定站位', 'warn');
    return;
  }

  // 第 2 拍起：僅半透明球員可拖曳
  if (playerHit.kind === 'preview') {
    // v0.5 第一步修正：落點未確認前，回動方 ghost 不可拖（先點地面設終點）
    const team = playerHit.id.startsWith('A') ? 'A' : 'B';
    if (team === shot.recoverer && shot.ballFrom && !shot.endpointConfirmed) {
      updateSystemPrompt('請先點選對方半場設定球終點', 'warn');
      return;
    }
    startDrag(playerHit.id, 'preview');
  } else {
    updateSystemPrompt('實體球員不可拖曳，請拖曳半透明球員', 'warn');
  }
}

function beginBallPick(shot) {
  const idx = getCurrentIndex();
  if (idx === 0) return;
  if (shot.pendingTo) {
    updateSystemPrompt('請先完成擊球點設定', 'warn');
    return;
  }
  ballPickMode = true;
  // v0.5 修復問題 5：選中球 → 球放大（鎖定俯瞰時）+ 黃色光圈
  setBallSelected(true, isViewLocked());
  updateSystemPrompt('已選中球，請點選地面改變終點位置', 'info');
}

function startDrag(id, kind) {
  const controls = getControls();
  controlsWereEnabled = controls ? controls.enabled : true;
  if (controls) controls.enabled = false;
  isDragging = true;
  dragTarget = { id, kind };
  dragMoved = false;
}

// ========== Pointer Move ==========

function handlePointerMove(e) {
  const { clientX, clientY } = e.touches
    ? { clientX: e.touches[0].clientX, clientY: e.touches[0].clientY }
    : { clientX: e.clientX, clientY: e.clientY };

  if (isDragging && dragTarget) {
    e.preventDefault();
    dragMoved = true;
    updatePointer(e);
    const ground = pickGround();
    if (!ground) return;

    const shot = getCurrentShot();
    const idx = getCurrentIndex();

    if (dragTarget.kind === 'real') {
      handleRealPlayerDrag(ground, shot, idx);
    } else {
      handlePreviewDrag(ground, shot, idx);
    }
    pendingGroundClick = false;
    return;
  }

  // 移動超過點擊門檻 → 視為旋轉視角，取消地面點擊
  // v0.5 第一步修正（路徑二）：僅在視角可旋轉（未鎖定）時取消；
  // 鎖定中視角不會轉動，按下後的小幅移動仍視為地面點擊
  if (pendingGroundClick) {
    const controls = getControls();
    const canRotate = !controls || controls.enabled;
    if (canRotate && Math.hypot(clientX - downClientX, clientY - downClientY) > CLICK_THRESHOLD_PX) {
      pendingGroundClick = false;
    }
  }
}

function handleRealPlayerDrag(ground, shot, idx) {
  const id = dragTarget.id;
  if (!shot.players[id]) return;

  let pos;
  if (idx === 0) {
    pos = clampToCourt(ground.x, ground.z);
  } else if (idx === 1) {
    // 第 1 拍：發球方/接球方各限己方半場
    pos = clampToOwnHalf(id.startsWith(shot.mover) ? shot.mover : shot.recoverer, ground.x, ground.z);
  } else {
    pos = clampToCourt(ground.x, ground.z);
  }

  shot.players[id].x = pos.x;
  shot.players[id].z = pos.z;

  // 設定拍拖動發球方 → 同步第 1 拍擊球點（與 2D 行為一致）
  if (idx === 0) {
    const shots = getShots();
    const serverTeam = shots[0]?.server || 'A';
    if (id.startsWith(serverTeam) && shots[1]) {
      shots[1].ballFrom.x = pos.x;
      shots[1].ballFrom.z = pos.z;
    }
  }

  // v0.5 階段5：第 1 拍拖動發球員 → 球起點跟著他（高度維持發球高度）
  if (idx === 1 && id.startsWith(shot.mover) && shot.ballFrom) {
    shot.ballFrom.x = pos.x;
    shot.ballFrom.z = pos.z;
    sync3DPositions();
  }

  // 第 1 拍拖動接球方：即時更新位置
  getPlayerMeshes()[id].position.set(pos.x, 0, pos.z);
  render2D();
  renderSideProfile(shot);
  updateParamPanel();
}

function handlePreviewDrag(ground, shot, idx) {
  if (idx < 2) return;
  const id = dragTarget.id;
  const team = id.startsWith('A') ? 'A' : 'B';
  const previewMesh = (window.__previewMeshes || {})[id];
  if (!previewMesh) return;

  if (!shot.previewPositions) shot.previewPositions = {};

  if (team === shot.mover) {
    // ① 移動方：吸附上一拍攔截點
    const shots = getShots();
    const prevShot = shots[idx - 1];
    // v0.5 第二步：未選 level 時預設低位，只吸附該 level 的攔截點
    const targetLevel = shot.hitLevelOverride ? (shot.hitLevel || 'low') : 'low';
    const nearest = prevShot ? findNearestInterceptPoint(ground.x, ground.z, prevShot.interceptPoints, targetLevel) : null;

    if (nearest) {
      const ip = nearest.ip;
      previewMesh.position.set(ip.pt.x, 0, ip.pt.z);
      shot.ballFrom = { x: ip.pt.x, y: ip.pt.y, z: ip.pt.z };
      shot.selectedInterceptIndex = nearest.idx;
      shot.hitPoint = {
        x: ip.pt.x, y: ip.pt.y, z: ip.pt.z,
        t: ip.t, height: ip.height, level: ip.level,
        moveSpeed: ip.moveSpeed, reachable: ip.reachable
      };
      shot.interception = { pt: { x: ip.pt.x, y: ip.pt.y, z: ip.pt.z }, t: ip.t, height: ip.height };
      shot.hitLevel = ip.level;
      shot.moveSpeed = ip.moveSpeed;
      if (shot.players[id]) shot.players[id].speed = ip.moveSpeed;
      shot.previewPositions[id] = { x: ip.pt.x, z: ip.pt.z };
      shot.pendingTo = false;
      // v0.5 第一步：重新吸附 → 舊終點失效，需重新點選地面確認
      shot.endpointConfirmed = false;
      shot.recoverConfirmed = false;
      ballPickMode = false;
      // v0.5 修復問題 5：重新吸附 → 取消選中視覺
      setBallSelected(false);
      updateSystemPrompt(`已吸附攔截點（高度 ${ip.height.toFixed(2)}m），請點選對方半場設定球終點`, 'ok');
    } else {
      const pos = clampToOwnHalf(team, ground.x, ground.z);
      previewMesh.position.set(pos.x, 0, pos.z);
      // v0.5：未吸附時仍記錄拖曳位置（供參數面板即時算速度）
      if (!shot.previewPositions) shot.previewPositions = {};
      shot.previewPositions[id] = { x: pos.x, z: pos.z };
      shot.ballFrom = null;
      shot.selectedInterceptIndex = null;
      shot.hitPoint = null;
      shot.interception = null;
      shot.pendingTo = true;
      shot.endpointConfirmed = false;
      shot.recoverConfirmed = false;
      updateSystemPrompt('未吸附攔截點，放開後本回合結束（不生成下一拍）', 'warn');
    }
  } else if (team === shot.recoverer) {
    // ③ 回動方：自由拖曳至回中位置（限己方半場）
    const pos = clampToOwnHalf(team, ground.x, ground.z);
    previewMesh.position.set(pos.x, 0, pos.z);
    shot.previewPositions[id] = { x: pos.x, z: pos.z };
    recalculateRecoverSpeed(shot, getState().mode, getState().appMode);
    updateSystemPrompt(`回動方（${team}隊）回中位置已更新`, 'info');
  }

  render2D();
  sync3DPositions();
  renderSideProfile(shot);
  updateParamPanel();
}

// ========== Pointer Up ==========

function handlePointerUp(e) {
  // 地面單純點擊 → 設定球終點
  if (pendingGroundClick && !isDragging) {
    pendingGroundClick = false;
    updatePointer(e);
    const ground = pickGround();
    const shot = getCurrentShot();
    if (ground && shot) handleGroundClick(ground, shot);
  }

  if (isDragging) {
    const shot = getCurrentShot();
    const idx = getCurrentIndex();

    if (dragTarget.kind === 'preview' && idx >= 2) {
      const team = dragTarget.id.startsWith('A') ? 'A' : 'B';
      if (team === shot.mover) {
        if (shot.ballFrom) {
          updateSystemPrompt('擊球點已設定，請點選對方半場設定球終點', 'ok');
        } else {
          updateSystemPrompt('未吸附攔截點，球落地，本回合結束', 'warn');
        }
      } else if (team === shot.recoverer) {
        // v0.5 第一步修正：零移動的點擊不算回動完成（避免誤吞地面點擊）
        if (dragMoved) {
          shot.recoverConfirmed = true;
          updateSystemPrompt('本拍完成，可新增下一拍', 'ok');
          updateLog();
        } else {
          updateSystemPrompt('請先點選對方半場設定球終點', 'warn');
        }
      }
    }

    // v0.5 階段5：實體球員拖曳結束 → 重建 3D 軌跡線（第 1 拍球起點跟隨發球員）
    if (dragTarget.kind === 'real') {
      refresh3DShotView(shot);
    }

    const controls = getControls();
    if (controls) controls.enabled = controlsWereEnabled;
  }

  isDragging = false;
  dragTarget = null;
}

// ========== 地面點擊：設定球終點 ==========

function handleGroundClick(groundPoint, shot) {
  const idx = getCurrentIndex();
  const state = getState();

  if (idx === 0) return;

  // 球複選模式：重新設定終點
  if (ballPickMode) {
    ballPickMode = false;
    // v0.5 修復問題 5：完成設定 → 取消選中視覺
    setBallSelected(false);
    finalizeBallEnd(groundPoint, shot);
    return;
  }

  if (idx === 1) {
    if (!shot.pendingTo) {
      updateSystemPrompt('第 1 拍已完成', 'info');
      return;
    }
    if (!shot.ballFrom) {
      updateSystemPrompt('請先點選發球球員作為起點', 'warn');
      return;
    }
    finalizeBallEnd(groundPoint, shot);
    return;
  }

  // 第 2 拍起：需先吸附攔截點
  if (!shot.ballFrom) {
    updateSystemPrompt('請先拖曳移動方半透明球員吸附攔截點', 'warn');
    return;
  }
  finalizeBallEnd(groundPoint, shot);
}

function finalizeBallEnd(groundPoint, shot) {
  const state = getState();
  const idx = getCurrentIndex();
  const pos = clampToCourt(groundPoint.x, groundPoint.z);

  if (!isEndpointOnOpponentHalf(shot, pos.z)) {
    updateSystemPrompt('球終點必須在擊球方的對方半場', 'warn');
    return;
  }

  shot.ballTo = { x: pos.x, y: 0.1, z: pos.z };
  shot.pendingTo = false;
  // v0.5 第一步：標記當前拍落點已確認（回動方 ghost 此後才可拖曳）
  shot.endpointConfirmed = true;
  autoMatchShotProperties(shot, getShots(), state.mode, state.appMode);

  // v0.5 修復問題 1：改終點後級聯後續拍起點
  const shots = getShots();
  cascadeBallPositions(idx, shots, state.mode, state.appMode);

  // v0.5 修復問題 1：後續拍球員退回起點（cascadeBallPositions 已把 players 對齊
  // 上一拍結束位置），並清除吸附結果，待用戶重新吸附
  for (let k = idx + 1; k < shots.length; k++) {
    const s = shots[k];
    s.hitPoint = null;
    s.interception = null;
    s.selectedInterceptIndex = null;
    s.endpointConfirmed = false;
    s.recoverConfirmed = false;
  }

  // 生成本拍攔截點（供下一拍 mover 使用）。
  // 3C-1 角色交替：下一拍 mover = 本拍 recoverer，無需下一拍已存在。
  const nextMover = shot.recoverer;
  const players = getPlayers(state.mode);
  const moverId = (players[nextMover] || [])[0];
  const moverStartPos = moverId
    ? (shot.previewPositions?.[moverId] || shot.players?.[moverId])
    : null;
  const prevMoveSpeed = idx === 1
    ? SPEED_BASELINE.FIRST_SHOT
    : (getShots()[idx - 1]?.moveSpeed || SPEED_BASELINE.FIRST_SHOT);

  if (nextMover && moverStartPos) {
    shot.interceptPoints = generateInterceptPoints(shot, moverStartPos, nextMover, prevMoveSpeed);
  }

  clearServeHighlight();
  render2D();
  sync3DPositions();
  renderSideProfile(shot);
  updateParamPanel();
  updateLog();
  refresh3DShotView(shot);
  updateSystemPrompt(`球終點已設定，請拖曳回動方（${shot.recoverer}隊）球員到回中位置`, 'ok');
}

// ========== v0.5 第二步：依所選 level 重新生成上一拍攔截點 ==========

/**
 * 依當前拍選中的 level（未選預設低位），重新生成上一拍的攔截點。
 * 只動 prevShot.interceptPoints；已吸附的 ballFrom / hitPoint 保留不變。
 */
export function regenerateInterceptPointsForShot(shot) {
  const shots = getShots();
  const idx = shots.indexOf(shot);
  if (idx < 2) return;
  const prevShot = shots[idx - 1];
  if (!prevShot || prevShot.isSetup || prevShot.pendingTo) return;

  const state = getState();
  const level = shot.hitLevelOverride ? (shot.hitLevel || 'low') : 'low';
  const players = getPlayers(state.mode);
  const moverId = (players[shot.mover] || [])[0];
  const moverStartPos = moverId
    ? (prevShot.previewPositions?.[moverId] || prevShot.players?.[moverId])
    : null;
  const prevMoveSpeed = (idx - 1) === 1
    ? SPEED_BASELINE.FIRST_SHOT
    : (shots[idx - 2]?.moveSpeed || SPEED_BASELINE.FIRST_SHOT);

  if (moverStartPos) {
    prevShot.interceptPoints = generateInterceptPoints(prevShot, moverStartPos, shot.mover, prevMoveSpeed, level);
  }
}

// v0.5 第二步：擊球高度改為用戶主動選（系統只列所選 level 的攔截點）
window.__setHitLevel = function(level) {
  const shot = getCurrentShot();
  const state = getState();
  if (!shot || shot.isSetup) return;
  if (state.currentShot === 1) return;   // 第 1 拍固定低位發球

  shot.hitLevel = level;
  shot.hitLevelOverride = true;

  // 保留已吸附點（ballFrom / hitPoint 不動），只重列所選 level 的攔截點
  regenerateInterceptPointsForShot(shot);
  // 對應高度光圈變亮
  highlightInterceptRings(level);
  refresh3DShotView(shot);
  render2D();
  sync3DPositions();
  renderSideProfile(shot);
  updateParamPanel();
  updateLog();

  if (shot.hitPoint && shot.hitPoint.level && shot.hitPoint.level !== level) {
    updateSystemPrompt('當前點與所選 level 不符，可重新拖曳吸附', 'warn');
  } else {
    const label = level === 'high' ? '高位' : level === 'mid' ? '中位' : '低位';
    updateSystemPrompt(`攔截高度已切換為${label}，僅顯示該高度的攔截點`, 'info');
  }
};

// ========== 拍次切換提示（main.js 鉤子呼叫） ==========

export function onShotChanged3D() {
  const shot = getCurrentShot();
  if (!shot) return;
  const idx = getCurrentIndex();
  ballPickMode = false;
  // v0.5 修復問題 5：切拍 → 取消選中視覺
  setBallSelected(false);

  if (idx === 0) {
    updateSystemPrompt('拖曳球員可調整發接發站位', 'info');
  } else if (idx === 1) {
    if (shot.pendingTo) {
      updateSystemPrompt('第 1 拍：先點選發球球員作為起點，再點選對方半場設定落點', 'info');
    } else {
      updateSystemPrompt('第 1 拍完成，可新增第 2 拍', 'ok');
    }
  } else {
    // v0.5 第二步：切到此拍時，依所選 level 重整上一拍攔截點顯示
    regenerateInterceptPointsForShot(shot);
    refresh3DShotView(shot);

    if (!shot.ballFrom) {
      updateSystemPrompt(`請拖曳半透明球員（移動方 ${shot.mover}隊）吸附光圈`, 'info');
    } else if (!shot.endpointConfirmed) {
      updateSystemPrompt('已吸附攔截點，請點選對方半場設定球終點', 'info');
    } else if (!shot.recoverConfirmed) {
      updateSystemPrompt(`請拖曳回動方（${shot.recoverer}隊）球員到回中位置`, 'info');
    } else {
      updateSystemPrompt('本拍完成，可新增下一拍', 'ok');
    }
  }
}

export function get3DInteractionsState() {
  return { isDragging, dragTarget, ballPickMode };
}
