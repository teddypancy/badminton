// js/3d/entities.js

import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.147.0/build/three.module.js';
import { COURT } from '../config/constants.js';
import { getState, getCurrentShot, getShots } from '../core/state.js';
import { getPlayers } from '../models/player.js';
import { getTrajectoryPoint, detectNetCollision } from '../core/physics.js';
import { getTrajectoryData } from '../core/trajectory.js';
import { getScene } from './scene.js';

let playerMeshes = {};
let shuttleMesh = null;
let landingShuttleMesh = null;   // v0.5 第一步：當前拍落點的羽毛球物件（可選中）
let trajectoryMesh = null;
let trailMesh = null;
export let ballTrail = [];

// ========== 建立球場 ==========

export function buildCourt() {
  const scene = getScene();

  // ---- 地板：roughness 1.0、metalness 0 = 無反光 ----
  const courtGeo = new THREE.PlaneGeometry(COURT.width_d, COURT.length);
  const courtMat = new THREE.MeshStandardMaterial({ 
    color: 0x1b5e20, 
    roughness: 1.0, 
    metalness: 0.0
  });
  const courtFloor = new THREE.Mesh(courtGeo, courtMat);
  courtFloor.rotation.x = -Math.PI / 2;
  // 不再 receiveShadow
  scene.add(courtFloor);

  // ---- 外圍 ----
  const outGeo = new THREE.PlaneGeometry(COURT.width_d + 3, COURT.length + 3);
  const outMat = new THREE.MeshStandardMaterial({ 
    color: 0x0f2847, 
    roughness: 1.0, 
    metalness: 0.0
  });
  const outFloor = new THREE.Mesh(outGeo, outMat);
  outFloor.rotation.x = -Math.PI / 2;
  outFloor.position.y = -0.01;
  scene.add(outFloor);

  // ---- 標線 ----
  const points = [];
  const addLine = (x1, z1, x2, z2) => {
    points.push(new THREE.Vector3(x1, 0.02, z1), new THREE.Vector3(x2, 0.02, z2));
  };

  const hw = COURT.width_d / 2;
  const hws = COURT.width_s / 2;
  const hl = COURT.length / 2;

  // 1. 雙打邊線（最外側）
  addLine(-hw, -hl, -hw, hl);
  addLine(hw, -hl, hw, hl);
  addLine(-hw, -hl, hw, -hl);
  addLine(-hw, hl, hw, hl);

  // 2. 單打邊線（內側）
  addLine(-hws, -hl, -hws, hl);
  addLine(hws, -hl, hws, hl);

  // 3. 雙打後發球線
  addLine(-hw, -COURT.double_back, hw, -COURT.double_back);
  addLine(-hw, COURT.double_back, hw, COURT.double_back);

  // 4. 單打發球線（延伸至雙打邊線）
  addLine(-hw, -COURT.service_line, hw, -COURT.service_line);
  addLine(-hw, COURT.service_line, hw, COURT.service_line);

  // 5. 中線（只畫到發球線）
  addLine(0, -hl, 0, -COURT.service_line);
  addLine(0, hl, 0, COURT.service_line);

  const lineGeo = new THREE.BufferGeometry().setFromPoints(points);
  const lineMat = new THREE.LineBasicMaterial({ color: 0xffffff });
  const lines = new THREE.LineSegments(lineGeo, lineMat);
  scene.add(lines);

  // ========================================
  // 球網
  // ========================================
  const postGeo = new THREE.CylinderGeometry(0.04, 0.04, COURT.net_height, 16);
  const postMat = new THREE.MeshStandardMaterial({ 
    color: 0xcccccc, 
    roughness: 1.0, 
    metalness: 0.0
  });

  const postL = new THREE.Mesh(postGeo, postMat);
  postL.position.set(-hw, COURT.net_height / 2, 0);
  scene.add(postL);

  const postR = new THREE.Mesh(postGeo, postMat);
  postR.position.set(hw, COURT.net_height / 2, 0);
  scene.add(postR);

  const netGeo = new THREE.PlaneGeometry(COURT.width_d, 0.8);
  const netMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.4,
    side: THREE.DoubleSide,
    roughness: 1.0,
    metalness: 0.0
  });
  const netMesh = new THREE.Mesh(netGeo, netMat);
  netMesh.position.set(0, COURT.net_height - 0.4, 0);
  scene.add(netMesh);

  const tapeGeo = new THREE.PlaneGeometry(COURT.width_d, 0.06);
  const tapeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  const tapeMesh = new THREE.Mesh(tapeGeo, tapeMat);
  tapeMesh.position.set(0, COURT.net_height - 0.03, 0);
  scene.add(tapeMesh);

  // 單打邊線與球網交點標記
  const dotGeo = new THREE.SphereGeometry(0.03, 8, 8);
  const dotMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const dotL = new THREE.Mesh(dotGeo, dotMat);
  dotL.position.set(-hws, 0.02, 0);
  scene.add(dotL);
  const dotR = new THREE.Mesh(dotGeo, dotMat);
  dotR.position.set(hws, 0.02, 0);
  scene.add(dotR);
}

// ========== 建立羽球 ==========

// 羽球外觀（錐形裙 + 球頭），擊球點與落點各一個
function makeShuttleGroup() {
  const group = new THREE.Group();

  const coneGeo = new THREE.ConeGeometry(0.08, 0.12, 12, 1, true);
  const coneMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide,
    roughness: 1.0,
    metalness: 0.0
  });
  const cone = new THREE.Mesh(coneGeo, coneMat);
  cone.position.y = 0.06;
  group.add(cone);

  const headGeo = new THREE.SphereGeometry(0.04, 12, 12);
  const headMat = new THREE.MeshStandardMaterial({
    color: 0xffd54f,
    roughness: 1.0,
    metalness: 0.0
  });
  const head = new THREE.Mesh(headGeo, headMat);
  head.position.y = 0.01;
  group.add(head);

  return group;
}

export function createShuttle() {
  const scene = getScene();

  // 擊球點的球
  shuttleMesh = makeShuttleGroup();
  scene.add(shuttleMesh);

  // 當前拍落點的球（平時隱藏，軌跡建立時顯示，可被點擊選中）
  landingShuttleMesh = makeShuttleGroup();
  landingShuttleMesh.visible = false;
  landingShuttleMesh.userData.role = 'landing';
  scene.add(landingShuttleMesh);

  return shuttleMesh;
}

// ========== 建立球員 ==========

export function buildPlayers() {
  const scene = getScene();
  const state = getState();
  const players = getPlayers(state.mode);
  const allIds = [...(players.A || []), ...(players.B || [])];

  Object.keys(playerMeshes).forEach(id => {
    if (!allIds.includes(id)) {
      scene.remove(playerMeshes[id]);
      delete playerMeshes[id];
    }
  });

  allIds.forEach(id => {
    if (!playerMeshes[id]) {
      const isTeamA = id.startsWith('A');
      const group = new THREE.Group();

      const bodyGeo = new THREE.CylinderGeometry(0.25, 0.25, 1.2, 16);
      const bodyMat = new THREE.MeshStandardMaterial({
        color: isTeamA ? 0x2196f3 : 0xff5252,
        roughness: 1.0,
        metalness: 0.0
      });
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      body.position.y = 0.6;
      // 不再 castShadow
      group.add(body);

      const headGeo = new THREE.SphereGeometry(0.22, 16, 16);
      const headMat = new THREE.MeshStandardMaterial({ 
        color: 0xffe0b2, 
        roughness: 1.0, 
        metalness: 0.0
      });
      const head = new THREE.Mesh(headGeo, headMat);
      head.position.y = 1.35;
      // 不再 castShadow
      group.add(head);

      playerMeshes[id] = group;
      // v0.5 3C-1：提供 Raycaster 向上追溯用
      group.userData.playerId = id;
      group.userData.kind = 'real';
      scene.add(group);
    }
  });
}

// ========== 同步 3D 位置 ==========

export function sync3DPositions(atEnd = false) {
  const state = getState();
  const shot = getCurrentShot();
  if (!shot) return;

  // v0.5 修復問題 8-1：實體球員 = 上一拍結束位置
  // 第 0 拍：設定拍站位；第 1 拍：第 0 拍 players；
  // 第 n 拍（n≥2）：第 n-1 拍 previewPositions[id]（無則第 n-1 拍 players[id]）
  const shots = getShots();
  const idx = shots.indexOf(shot);
  let endPosById = null;
  if (idx === 1) {
    endPosById = shots[0]?.players || null;
  } else if (idx >= 2) {
    const prev = shots[idx - 1];
    endPosById = { ...(prev?.players || {}), ...(prev?.previewPositions || {}) };
  }

  Object.entries(shot.players).forEach(([id, cur]) => {
    if (!playerMeshes[id]) return;
    const pos = endPosById ? (endPosById[id] || cur) : cur;
    playerMeshes[id].position.set(pos.x, 0, pos.z);
  });

  if (shot.isSetup) {
    const serverTeam = shot.server || 'A';
    const serverId = (getPlayers(state.mode)[serverTeam] || [])[0];
    const serverP = shot.players[serverId] || { x: 0, z: serverTeam === 'A' ? 3.35 : -3.35 };
    if (shuttleMesh) {
      shuttleMesh.visible = true;
      shuttleMesh.position.set(serverP.x, 0.85, serverP.z);
    }
    if (trajectoryMesh) trajectoryMesh.visible = false;
    return;
  }

  const targetPoint = atEnd ? shot.ballTo : shot.ballFrom;
  if (shuttleMesh) {
    // 3C-1：第 2 拍起尚未吸附攔截點時 ballFrom 為 null（球落地、回合結束），隱藏球體避免對 null 取址
    if (targetPoint) {
      shuttleMesh.visible = true;
      shuttleMesh.position.set(targetPoint.x, targetPoint.y || 0.85, targetPoint.z);
    } else {
      shuttleMesh.visible = false;
    }
  }

  update3DTrajectory(shot);
}

// ========== 更新 3D 軌跡 ==========

function update3DTrajectory(shot) {
  const scene = getScene();

  // 清除舊軌跡
  if (trajectoryMesh) {
    scene.remove(trajectoryMesh);
    trajectoryMesh = null;
  }

  // v0.2A：停用 3D 黃色軌跡管（只保留拖尾）
  return;

  // 以下為原本的生成邏輯（保留供未來使用）
  /*
  if (!shot || shot.isSetup || shot.pendingTo) return;

  const data = getTrajectoryData(shot, 40);
  if (data.points.length < 2) return;

  const points = data.points.map(p => new THREE.Vector3(p.x, p.y, p.z));
  const curve = new THREE.CatmullRomCurve3(points);
  const tubeGeo = new THREE.TubeGeometry(curve, 64, 0.025, 8, false);
  const tubeMat = new THREE.MeshStandardMaterial({
    color: 0xffd54f,
    emissive: 0xf57c00,
    emissiveIntensity: 0.4,
    roughness: 1.0,
    metalness: 0.0
  });
  trajectoryMesh = new THREE.Mesh(tubeGeo, tubeMat);
  scene.add(trajectoryMesh);
  */
}

// ========== 球體尾跡 ==========

export function updateBallTrail() {
  const scene = getScene();

  if (trailMesh) {
    scene.remove(trailMesh);
    trailMesh = null;
  }

  if (ballTrail.length < 2) return;

  const trailPoints = ballTrail.slice(-60);
  const pts = trailPoints.map(p => new THREE.Vector3(p.x, p.y, p.z));
  
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = new THREE.LineBasicMaterial({
    color: 0xffd54f,
    transparent: true,
    opacity: 0.8
  });
  trailMesh = new THREE.Line(geo, mat);
  scene.add(trailMesh);
}

export function clearBallTrail() {
  ballTrail = [];
  updateBallTrail();
}

export function getPlayerMeshes() { return playerMeshes; }
export function getShuttleMesh() { return shuttleMesh; }
export function getLandingShuttleMesh() { return landingShuttleMesh; }

// ========== v0.5 修復問題 5：選中球的視覺回饋 ==========
let ballHighlightRing = null;

export function setBallSelected(selected, isTopView) {
  const shuttle = getShuttleMesh();
  const scene = getScene();

  if (ballHighlightRing) {
    scene.remove(ballHighlightRing);
    if (ballHighlightRing.geometry) ballHighlightRing.geometry.dispose();
    if (ballHighlightRing.material) ballHighlightRing.material.dispose();
    ballHighlightRing = null;
  }

  if (!shuttle) return;

  if (selected) {
    const scale = isTopView ? 1.8 : 1.0;
    shuttle.scale.set(scale, scale, scale);

    const geo = new THREE.RingGeometry(0.12, 0.18, 32);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffd54f,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    ballHighlightRing = new THREE.Mesh(geo, mat);
    ballHighlightRing.rotation.x = -Math.PI / 2;
    ballHighlightRing.position.copy(shuttle.position);
    ballHighlightRing.position.y = 0.05;
    scene.add(ballHighlightRing);
  } else {
    shuttle.scale.set(1, 1, 1);
  }
}

// ========== 擊球水紋 ==========
let rippleMesh = null;

export function showHitRipple(x, z) {
  const scene = getScene();
  if (rippleMesh) {
    scene.remove(rippleMesh);
    if (rippleMesh.geometry) rippleMesh.geometry.dispose();
    if (rippleMesh.material) rippleMesh.material.dispose();
    rippleMesh = null;
  }
  const geo = new THREE.RingGeometry(0.01, 0.15, 32);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffd54f,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  rippleMesh = new THREE.Mesh(geo, mat);
  rippleMesh.rotation.x = -Math.PI / 2;
  rippleMesh.position.set(x, 0.05, z);
  rippleMesh.userData.startTime = performance.now();
  rippleMesh.userData.active = true;
  scene.add(rippleMesh);
}

export function updateHitRipple() {
  if (!rippleMesh || !rippleMesh.userData.active) return;
  const elapsed = performance.now() - rippleMesh.userData.startTime;
  const DURATION = 400;
  if (elapsed >= DURATION) {
    const scene = getScene();
    scene.remove(rippleMesh);
    if (rippleMesh.geometry) rippleMesh.geometry.dispose();
    if (rippleMesh.material) rippleMesh.material.dispose();
    rippleMesh = null;
    return;
  }
  const ratio = elapsed / DURATION;
  const scale = 1 + ratio * 3;
  rippleMesh.scale.set(scale, scale, scale);
  rippleMesh.material.opacity = 0.9 * (1 - ratio);
}

// ========== v0.5 3C-1：半透明預覽球員 ==========

function disposeGroup(group) {
  group.traverse(obj => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) obj.material.dispose();
  });
}

/**
 * 建立半透明預覽球員（全體球員各一隻，平時隱藏）
 */
export function buildPreviewPlayers() {
  const scene = getScene();
  const state = getState();
  const players = getPlayers(state.mode);
  const allIds = [...(players.A || []), ...(players.B || [])];

  if (!window.__previewMeshes) window.__previewMeshes = {};

  // 模式切換後清除不存在的舊預覽球員
  Object.keys(window.__previewMeshes).forEach(id => {
    if (!allIds.includes(id)) {
      scene.remove(window.__previewMeshes[id]);
      disposeGroup(window.__previewMeshes[id]);
      delete window.__previewMeshes[id];
    }
  });

  allIds.forEach(id => {
    if (window.__previewMeshes[id]) return;

    const group = new THREE.Group();

    const bodyGeo = new THREE.CylinderGeometry(0.25, 0.25, 1.2, 16);
    const bodyMat = new THREE.MeshStandardMaterial({
      color: id.startsWith('A') ? 0x2196f3 : 0xff5252,
      transparent: true,
      opacity: 0.4,
      roughness: 1.0,
      metalness: 0.0
    });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.position.y = 0.6;
    group.add(body);

    const headGeo = new THREE.SphereGeometry(0.22, 16, 16);
    const headMat = new THREE.MeshStandardMaterial({
      color: 0xffe0b2,
      transparent: true,
      opacity: 0.4,
      roughness: 1.0,
      metalness: 0.0
    });
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.y = 1.35;
    group.add(head);

    group.userData.playerId = id;
    group.userData.kind = 'preview';
    group.visible = false;

    window.__previewMeshes[id] = group;
    scene.add(group);
  });
}

/**
 * 同步預覽球員位置：mover / recoverer 顯示於當前拍結束位置，其餘隱藏
 * v0.5 修復問題 8-2：位置 = 當前拍 previewPositions[id]（球軌跡結束時要移動到的位置），
 * 尚未設定 previewPositions 時顯示 shot.players[id]
 */
export function syncPreviewPositions() {
  const state = getState();
  const shot = getCurrentShot();
  const previewMeshes = window.__previewMeshes || {};
  if (!shot) {
    Object.values(previewMeshes).forEach(m => { m.visible = false; });
    return;
  }
  const players = getPlayers(state.mode);

  const activeIds = new Set([
    ...(players[shot.mover] || []),
    ...(players[shot.recoverer] || [])
  ]);

  Object.entries(previewMeshes).forEach(([id, previewMesh]) => {
    if (!activeIds.has(id)) {
      previewMesh.visible = false;
      return;
    }
    const pos = (shot.previewPositions && shot.previewPositions[id]) || shot.players[id];
    if (!pos) {
      previewMesh.visible = false;
      return;
    }
    previewMesh.position.set(pos.x, 0, pos.z);
    previewMesh.scale.set(1, 1, 1);
    previewMesh.visible = true;
  });
}

// ========== v0.5 3C-1：實體球員縮放（第 2 拍起縮小一號） ==========

export function updateRealPlayerScale() {
  const state = getState();
  const idx = state.currentShot;
  // 第 0、1 拍實體正常大小且可點選；
  // 第 2 拍起縮小一號與半透明預覽球員區別，且實體不參與 Raycaster（僅半透明可拖）
  const scale = idx >= 2 ? 0.5 : 1.0;
  Object.values(playerMeshes).forEach(mesh => {
    mesh.scale.set(scale, scale, scale);
    mesh.traverse(child => {
      if (!child.isMesh) return;
      if (idx >= 2) {
        child.raycast = function () {};
      } else if (child.userData._raycastDisabled) {
        child.raycast = THREE.Mesh.prototype.raycast;
        child.userData._raycastDisabled = false;
      }
    });
    if (idx >= 2) {
      mesh.traverse(child => { child.userData._raycastDisabled = true; });
    }
  });
}

// ========== v0.5 第一步：攔截點（黃色實心圓，位於上一拍軌跡上） ==========

/**
 * 依攔截點陣列建立黃色實心圓球（位於上一拍軌跡的 3D 攔截位置，僅可達點顯示）
 */
export function buildInterceptRings(interceptPoints) {
  const scene = getScene();
  if (window.__interceptRings) {
    window.__interceptRings.forEach(r => {
      scene.remove(r);
      if (r.geometry) r.geometry.dispose();
      if (r.material) r.material.dispose();
    });
  }
  window.__interceptRings = [];

  if (!interceptPoints) return;

  interceptPoints.forEach(ip => {
    if (!ip.reachable) return;
    const geo = new THREE.SphereGeometry(0.09, 16, 16);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffd54f,
      transparent: true,
      opacity: 0.95
    });
    const dot = new THREE.Mesh(geo, mat);
    // 置於上一拍軌跡上的實際攔截位置（含高度）
    dot.position.set(ip.pt.x, ip.pt.y, ip.pt.z);
    dot.userData.level = ip.level;
    dot.userData.interceptPoint = ip;
    scene.add(dot);
    window.__interceptRings.push(dot);
  });
}

/**
 * 選高度時：對應 level 攔截點變亮，其他變暗淡但仍可選
 */
export function highlightInterceptRings(level) {
  const rings = window.__interceptRings || [];
  rings.forEach(ring => {
    if (level && ring.userData.level === level) {
      ring.material.opacity = 1.0;
      ring.material.color.setHex(0xffeb3b);
    } else if (level) {
      ring.material.opacity = 0.3;
      ring.material.color.setHex(0xffd54f);
    } else {
      ring.material.opacity = 0.95;
      ring.material.color.setHex(0xffd54f);
    }
  });
}

// ========== v0.5 第一步：3D 球軌跡（管狀加粗：上一拍藍、當前拍黃） ==========

let prevTrajectoryMesh = null;
let curTrajectoryMesh = null;

function buildTrajectoryLine(shot, color, opacity) {
  if (!shot || shot.isSetup || shot.pendingTo) return null;
  if (!shot.ballFrom || !shot.ballTo) return null;

  const group = new THREE.Group();
  const STEPS = 60;
  const netInfo = detectNetCollision(shot);

  if (netInfo.netted) {
    // 下網：分兩段——t ≤ tNet 實線、t > tNet 虛線（降透明度）
    const tNet = netInfo.t;
    const solidSteps = Math.max(2, Math.ceil(STEPS * tNet));
    const ptsSolid = [];
    for (let i = 0; i <= solidSteps; i++) {
      const t = (i / solidSteps) * tNet;
      const p = getTrajectoryPoint(shot, t);
      ptsSolid.push(new THREE.Vector3(p.x, p.y, p.z));
    }
    if (ptsSolid.length >= 2) {
      const curve1 = new THREE.CatmullRomCurve3(ptsSolid, false, 'centripetal');
      const geo1 = new THREE.TubeGeometry(curve1, Math.max(8, solidSteps), 0.03, 8, false);
      const mat1 = new THREE.MeshBasicMaterial({ color, transparent: true, opacity });
      group.add(new THREE.Mesh(geo1, mat1));
    }
    const dashSteps = Math.max(2, STEPS - solidSteps);
    const ptsDash = [];
    for (let i = 0; i <= dashSteps; i++) {
      const t = tNet + (1 - tNet) * (i / dashSteps);
      const p = getTrajectoryPoint(shot, t);
      ptsDash.push(new THREE.Vector3(p.x, p.y, p.z));
    }
    if (ptsDash.length >= 2) {
      const curve2 = new THREE.CatmullRomCurve3(ptsDash, false, 'centripetal');
      const geo2 = new THREE.TubeGeometry(curve2, Math.max(8, dashSteps), 0.03, 8, false);
      const mat2 = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: opacity * 0.3 });
      group.add(new THREE.Mesh(geo2, mat2));
    }
  } else {
    const pts = [];
    for (let i = 0; i <= STEPS; i++) {
      const p = getTrajectoryPoint(shot, i / STEPS);
      pts.push(new THREE.Vector3(p.x, p.y, p.z));
    }
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    const geo = new THREE.TubeGeometry(curve, 80, 0.03, 8, false);
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity });
    group.add(new THREE.Mesh(geo, mat));
  }

  return group;
}

function buildTrajectoryLines(shot) {
  const scene = getScene();

  // v0.5：buildTrajectoryLine 回傳 Group（下網時含實線＋虛線兩段），需逐子物件 dispose
  const disposeTrajectory = (mesh) => {
    if (!mesh) return;
    scene.remove(mesh);
    mesh.traverse(child => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) child.material.dispose();
    });
  };

  if (prevTrajectoryMesh) {
    disposeTrajectory(prevTrajectoryMesh);
    prevTrajectoryMesh = null;
  }
  if (curTrajectoryMesh) {
    disposeTrajectory(curTrajectoryMesh);
    curTrajectoryMesh = null;
  }

  const shots = getShots();
  const idx = shots.indexOf(shot);

  // 上一拍軌跡（藍色加粗管）
  const prevShot = idx > 0 ? shots[idx - 1] : null;
  if (prevShot && !prevShot.isSetup) {
    prevTrajectoryMesh = buildTrajectoryLine(prevShot, 0x2196f3, 0.9);
    if (prevTrajectoryMesh) scene.add(prevTrajectoryMesh);
  }

  // 本拍軌跡（黃色加粗管）
  curTrajectoryMesh = buildTrajectoryLine(shot, 0xffd54f, 1.0);
  if (curTrajectoryMesh) scene.add(curTrajectoryMesh);

  // 當前拍落點羽毛球：隨當前拍軌跡顯示於 ballTo，可被點擊選中
  if (landingShuttleMesh) {
    if (curTrajectoryMesh && shot.ballTo) {
      landingShuttleMesh.visible = true;
      landingShuttleMesh.position.set(shot.ballTo.x, shot.ballTo.y || 0.1, shot.ballTo.z);
    } else {
      landingShuttleMesh.visible = false;
    }
  }
}

/**
 * v0.5 3C-2：播放時隱藏全軌跡線與落點球（只留拖尾）；非播放時由 refresh3DShotView 重建
 */
export function setTrajectoryLinesVisible(visible) {
  if (prevTrajectoryMesh) prevTrajectoryMesh.visible = visible;
  if (curTrajectoryMesh) curTrajectoryMesh.visible = visible;
  if (landingShuttleMesh) landingShuttleMesh.visible = visible;
}

/**
 * v0.5 3C-2：進入/離開播放模式時切換實體球員狀態。
 * 播放中所有球員恢復正常縮放並開啟 Raycaster（3C-1 第 2 拍起的縮小/禁用只屬編輯模式）；
 * 離開播放時由 refresh3DShotView → updateRealPlayerScale 依當前拍重設。
 */
export function setPlayersPlaybackMode(isPlaying) {
  if (!isPlaying) return;
  Object.values(playerMeshes).forEach(mesh => {
    mesh.scale.set(1, 1, 1);
    mesh.traverse(child => {
      if (!child.isMesh) return;
      if (child.userData._raycastDisabled) {
        child.raycast = THREE.Mesh.prototype.raycast;
        child.userData._raycastDisabled = false;
      }
    });
  });
}

/**
 * v0.5 3C-1：切換拍次後一併刷新 3D 編輯視覺
 * （半透明球員、實體縮放、上拍光圈、新舊軌跡線）
 */
export function refresh3DShotView(shot) {
  if (!shot) return;
  buildPreviewPlayers();
  syncPreviewPositions();
  updateRealPlayerScale();

  const shots = getShots();
  const idx = shots.indexOf(shot);
  const prevShot = idx > 0 ? shots[idx - 1] : null;
  if (prevShot && prevShot.interceptPoints && prevShot.interceptPoints.length > 0) {
    buildInterceptRings(prevShot.interceptPoints);
  } else {
    buildInterceptRings([]);
  }

  buildTrajectoryLines(shot);
}