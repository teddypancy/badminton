// js/3d/controls.js

import { getCamera, getControls } from './scene.js';

// v0.5 3B：視角鎖定狀態
let viewLocked = false;

export function setCameraView(viewType) {
  const camera = getCamera();
  const controls = getControls();

  if (!camera || !controls) {
    console.warn('Camera or controls not initialized');
    return;
  }

  document.querySelectorAll('.view-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === viewType);
  });

  switch (viewType) {
    case 'top':
      // v0.5 階段5：俯瞰距離調為 17（完整可見球場、球員與球清晰）
      camera.position.set(0, 17, 0.01);
      controls.target.set(0, 0, 0);
      break;
    case 'side':
      camera.position.set(10, 3, 0);
      controls.target.set(0, 1, 0);
      break;
    case '45':
      camera.position.set(9, 9, 8);
      controls.target.set(0, 0, 0);
      break;
    case 'high':
      camera.position.set(0, 12, 12);
      controls.target.set(0, 0, 0);
      break;
    case 'low':
      camera.position.set(0, 2.0, 11);
      controls.target.set(0, 1.2, 0);
      break;
    default:
      camera.position.set(9.5, 10.5, 11.5);
      controls.target.set(0, 0, 0);
  }
  controls.update();
}

// v0.5 階段5：查詢視角鎖定狀態（interactions.js 編輯入口檢查用）
export function isViewLocked() {
  return viewLocked;
}

// v0.5 修復問題 3：鎖定俯瞰視角（橫向，順時針 90 度，與側視圖對齊）
function setLockedTopView() {
  const camera = getCamera();
  const controls = getControls();
  if (!camera || !controls) return;
  camera.position.set(0.01, 17, 0);   // 相機在正上方（y=17），水平偏移在 X 軸 → 俯瞰且球場長軸呈水平
  controls.target.set(0, 0, 0);
  controls.update();
}

// v0.5 3B：視角鎖定開關
export function setViewLock(locked) {
  viewLocked = locked;
  const controls = getControls();
  if (controls) {
    if (locked) {
      // v0.5 階段5：鎖定時清除阻尼慣性殘餘
      // 暫關阻尼 → update() 套用並清零慣性 → 恢復原阻尼設定，確保視角立即停止
      const wasDamping = controls.enableDamping;
      controls.enableDamping = false;
      controls.update();
      controls.enableDamping = wasDamping;
      controls.enabled = false;
      setLockedTopView();   // v0.5 修復問題 3：鎖定改用橫向俯瞰（原為 setCameraView('top')）
    } else {
      controls.enabled = true;
    }
  }
  // 更新按鈕狀態
  const btn = document.getElementById('btn-view-lock');
  if (btn) {
    btn.classList.toggle('active', locked);
    btn.textContent = locked ? '🔓 解除鎖定' : '🔒 鎖定視角';
  }
}

// v0.5 3B：綁定視角鎖定按鈕點擊事件（延遲綁定，確保 DOM 就緒）
function bindViewLockButton() {
  const btn = document.getElementById('btn-view-lock');
  if (!btn) return;
  if (btn.dataset.bound === '1') return;
  btn.dataset.bound = '1';
  btn.addEventListener('click', () => {
    setViewLock(!viewLocked);
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bindViewLockButton);
} else {
  bindViewLockButton();
}
