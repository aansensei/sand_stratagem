// Main entry point and game controller.
// Screens: menu, campaign, skirmish, guide, settings, war table and result.
// War table phases: LOGISTICS, DEPLOYMENT, BATTLE, RESULT, stepped at a fixed 30 Hz with render interpolation.

import {
  CAPTURE,
  battleTimeLimit,
  FACTIONS,
  GAME_STATES,
  GRID_COLS,
  GRID_ROWS,
  HAN_DEPLOY_MAX_COL,
  MAX_BATTLE_TICKS,
  PALETTE,
  SIEGE_CONSTANTS,
  SIM_FIXED_DT,
  SIM_TICK_RATE,
  STRATAGEMS,
  TERRAIN,
  TERRAIN_CONFIG,
  UNIT_COUNTERS,
  UNIT_ORDER,
  UNIT_STATS,
  UNIT_TYPES,
} from './core/constants.js';
import { i18n, t } from './core/i18n.js';
import { createSeedCode } from './core/rng.js';
import { CAMPAIGN_STAGES } from './data/campaign.js';
import { DOCTRINES } from './ai/aiDoctrine.js';
import { isDeathGroundTile } from './sim/battleEngine.js';
import { buildScenario, createEngine } from './sim/scenario.js';
import {
  buildCustomScenario,
  createBlankCustomGrid,
  decodeCustomShareCode,
  encodeCustomShareCode,
  validateCustomMap,
} from './data/customBattle.js';
import { isUnlocked, judgeSeals, loadProgress, recordVictory, resetProgress, stageIndex } from './core/progress.js';
import { renderBriefing, renderCampaign } from './ui/campaignScreen.js';
import { drawMechanics, drawNight } from './render/mechanics.js';
import {
  createProjection,
  drawCellMark,
  drawDeployZone,
  drawFlag,
  drawGates,
  drawMinimap,
  drawObjectives,
  drawSiegeObjects,
  drawTargetArea,
  paintTerrain,
} from './render/boardRenderer.js';
import { renderStratagemEffects, renderUnits } from './render/unitRenderer.js';
import { unitPortrait } from './render/figures.js';
import { CHU, GOLD, HAN, INK } from './render/ink.js';
import { FxPool } from './render/fxPool.js';
import { MenuScene } from './render/menuScene.js';
import { ResultScene, formatDuration } from './ui/resultScene.js';
import { soundEngine } from './audio/soundEngine.js';
import { bindUiAudio } from './audio/uiAudio.js';
import { iconSvg } from './render/icons.js';
import { BattleHud } from './ui/battleHud.js';
import { BoardView } from './ui/boardView.js';
import { installViewportGuards } from './ui/viewport.js';
import { reservePolicy, reserveEntry } from './sim/reserves.js';
import { createWarPlan, columnForType, validateWarPlan } from './sim/commands.js';
import { CommandPanel } from './ui/commandPanel.js';
import { drawCommandPlans, drawColumnBadges, drawFormationGhosts, drawSelectedOrderLines } from './render/commands.js';
import { computeDragFormation, computeFormationSlots } from './sim/formation.js';
import { LivingBoard } from './render/livingBoard.js';
import { visibleFromSpot, AMBUSH_KINDS } from './sim/ambush.js';
import { CUSTOM_PRESETS, CUSTOM_WEATHER, CUSTOM_TIMES, CUSTOM_OBJECTIVES, COMMAND_TEMPER } from './data/customOptions.js';
import { buildWatchScenario } from './ai/watchBattle.js';
import { StarterArmy } from './ai/armyDraft.js';
import { draftArmy, placeFormation } from './data/armyPresets.js';
import { SimpleSetup } from './ui/simpleSetup.js';

if (typeof document !== 'undefined') installViewportGuards();

const MAX_SIM_STEPS_PER_FRAME = 12;
const RESULT_DELAY_MS = 1100;
const PEEK_MS = 2400;
const SETTINGS_KEY = 'sand_stratagem_settings';
const FORMATIONS_KEY = 'sand_stratagem_formations_v1';
const SEED_PATTERN = /^[A-Z0-9-]{3,12}$/;
const FULL_UNLOCKS = { units: UNIT_ORDER, stratagems: Object.keys(STRATAGEMS), scouts: true, besiege: true };
const GUIDE_TERRAIN = [
  TERRAIN.FOREST,
  TERRAIN.HILL,
  TERRAIN.RIVER,
  TERRAIN.FORD,
  TERRAIN.MOAT,
  TERRAIN.STAIRS,
  TERRAIN.WALL,
  TERRAIN.GATE,
  TERRAIN.RUBBLE,
];

const $ = (id) => document.getElementById(id);
const coarsePointer = () => window.matchMedia('(pointer: coarse)').matches;

function loadSettings() {
  const settings = { volume: 80, musicVolume: 65, quality: 'high' };
  try {
    Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {});
  } catch {
    // Storage can be unavailable in private windows.
  }
  return settings;
}

function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Storage can be unavailable in private windows.
  }
}

export class WarTableApp {
  constructor() {
    this.screen = 'menu';
    this.state = GAME_STATES.MENU;
    this.stageId = CAMPAIGN_STAGES[0].id;
    this.progress = loadProgress();
    this.unlocks = FULL_UNLOCKS;
    this.pendingStage = null;
    this.lastSeals = null;
    this.seed = createSeedCode('CHU');
    this.skirmishSeed = createSeedCode('CHU');

    this.stage = null;
    this.doctrine = null;
    this.chuPlan = null;
    this.scouted = false;
    this.besiegeDays = 0;

    this.recruited = this._emptyCounts();
    this.hanDeployments = [];
    this.selectedReserveType = UNIT_TYPES.INFANTRY;
    this.selectedUnitId = null;
    this.deployMode = 'single';
    this.linePreviewCells = [];
    this.dragging = null;
    this.nextHanId = 1;

    this.engine = null;
    this.battlePaused = false;
    this.battleSpeed = 1;
    this.activeStratagem = null;
    this.selectedBattleIds = new Set();
    this.battleOrderMode = null;
    this.orderGhostSlots = null;
    this.orderDragLine = null;
    this.replayMode = false;
    this.watchMode = false;
    this.watchSetup = false;
    this.watchShowHan = true;
    this.watchShowChu = true;
    this.lastReplayInputs = null;
    this.lastResult = null;
    this.simAccumulator = 0;
    this.renderAlpha = 1;

    this.fx = new FxPool();
    this.cursor = { col: 3, row: 4 };
    this.keyboardCursor = false;
    this.hover = null;
    this.peek = null;
    this.customCfg = {
      source: 'SEEDED',
      seed: createSeedCode('CHU'),
      stageId: CAMPAIGN_STAGES[0].id,
      playerGold: 1400,
      playerProvisions: 650,
      enemyBudget: 1300,
      aiDiff: 'STANDARD',
      doctrineId: 'AUTO',
      besiegeDays: 0,
      ...createBlankCustomGrid(),
    };
    this.customBrush = TERRAIN.WALL;
    this._customPainting = false;
    this.isCustomMatch = false;
    this.ledgerHidden = false;
    this.returnToPause = false;
    this.onConfirm = null;
    this.onCancel = null;
    this.time = 0;
    this.lastFrameTs = 0;
    this.padReady = 0;
    this.settings = loadSettings();

    this.boardStage = $('board-stage');
    this.pauseDialog = $('pause-dialog');
    this.confirmDialog = $('confirm-dialog');
    this.briefingDialog = $('briefing-dialog');

    this.board = new BoardView(this.boardStage, $('war-canvas'), {
      onTap: (cell) => this._tapCell(cell),
      isOrderDragMode: (e, secondary) => this.screen === 'war' && this.state === GAME_STATES.BATTLE && !this.watchMode && !this.replayMode && this.selectedBattleIds.size > 0 && (this.battleOrderMode === 'MOVE' || this.battleOrderMode === 'ATTACK_MOVE' || this.pendingCommand === 'MOVE' || this.pendingCommand === 'ATTACK_MOVE' || (secondary && this.board.zoom <= 1.02)),
      onOrderDragPreview: (a, b) => this._updateOrderDragPreview(a, b),
      onOrderDragCommit: (a, b, moved) => this._commitOrderDrag(a, b, moved),
      isBoxMode: (e) => this.screen === 'war' && ((this.state === GAME_STATES.BATTLE && !this.watchMode && (e.pointerType === 'mouse' || this.commandSelection === 'box')) || (this.state === GAME_STATES.DEPLOYMENT && this.commandSelection === 'box')),
      isPaintMode: () => this.screen === 'custom' ? this.customCfg.source === 'EDITOR' : this.state === GAME_STATES.DEPLOYMENT && this.commandSelection === 'paint',
      onBoxPreview: (a, b) => { this.selectionBox = a && b ? { a, b } : null; },
      onBoxSelect: (a, b) => this._boxSelect(a, b),
      onPaintSelect: (a, b) => this.screen === 'custom' ? this._paintCustomStroke(a, b) : this._paintColumn(a, b),
      onDoubleTap: (cell) => this._doubleTapCell(cell),
      onPeek: (cell) => { if (cell) this._peekAt(cell); },
      onSecondary: (cell) => this._secondaryCell(cell),
      onGrab: (cell) => this._grabUnit(cell),
      onDrag: (at) => this._dragUnit(at),
      onDrop: (cell) => this._dropUnit(cell),
      onHover: (cell) => this._hoverCell(cell),
      isLineMode: (e) => this.screen === 'war' && this.state === GAME_STATES.DEPLOYMENT && (this.deployMode === 'line' || e?.shiftKey),
      onLinePreview: (a, b) => this._updateLinePreview(a, b),
      onLineCommit: (a, b) => this._commitLinePaint(a, b),
      onZoom: (zoom) => {
        $('zoom-readout').textContent = `${Math.round(zoom * 100)}%`;
      },
    });
    this.scene = new MenuScene($('bg-canvas'));
    this.resultScene = new ResultScene(document.querySelector('[data-screen="result"]'));

    this.battleHud = new BattleHud(
      {
        hanCount: $('battle-han-count'),
        chuCount: $('battle-chu-count'),
        gateHp: $('battle-gate-hp'),
        pauseBtn: $('btn-pause'),
        speed05Btn: $('btn-speed-05x'),
        speed1Btn: $('btn-speed-1x'),
        speed2Btn: $('btn-speed-2x'),
        speed4Btn: $('btn-speed-4x'),
        momentumEl: $('battle-momentum'),
        momentumFill: $('battle-momentum-fill'),
        targetingBanner: $('targeting-banner'),
        stratagemList: $('stratagem-list'),
      },
      {
        translate: t,
        renderIcon: iconSvg,
        onStratagemClick: (id) => this._onStratagemClick(id),
      }
    );

    this.livingBoard = new LivingBoard();
    this.commandPrep = new CommandPanel(this, $('command-prep'), true);
    this.commandBattle = new CommandPanel(this, $('command-battle'), false);
    this._buildUnitLists();
    this._bindScreens();
    this._bindCustom();
    this._bindWarTable();
    this._bindInput();
    this.simpleSetup = new SimpleSetup(this);

    soundEngine.setVolume(this.settings.volume / 100);
    soundEngine.setMusicVolume(this.settings.musicVolume / 100);
    bindUiAudio();
    this.board.setQuality(this.settings.quality);

    i18n.onChange(() => this._translate());
    i18n.applyToDOM();
    this._translate();
    this.show('menu');
    requestAnimationFrame((ts) => this._loop(ts));
  }

  // Screens

  show(name) {
    const previous = this.screen;
    this.screen = name;
    if (previous && previous !== name) soundEngine.play('ui.transition');
    soundEngine.setScene(name);
    if (name === 'custom') {
      if (!this.warBoardParent) this.warBoardParent = this.boardStage.parentElement;
      $('custom-board-slot').append(this.boardStage);
      if (previous !== 'custom') this.board.fit();
      this.board.needsLayout = true;
    } else if (name === 'war' && this.warBoardParent) {
      this.warBoardParent.prepend(this.boardStage); this.board.needsLayout = true;
    }
    document.querySelectorAll('.screen').forEach((el) => el.classList.toggle('active', el.dataset.screen === name));
    const hideMenuBg = name === 'war' || name === 'custom' || name === 'result';
    $('bg-canvas').classList.toggle('hidden', hideMenuBg);
    if (hideMenuBg) this.scene.stop();
    else this.scene.start();
    if (previous === 'result' && name !== 'result') this.resultScene.stop();

    if (name === 'skirmish') this._renderSkirmish();
    if (name === 'custom') this._renderCustom();
    if (name === 'campaign') this._renderCampaign();
    if (name === 'settings') this._syncSettings();

    const focus = {
      menu: '.menu-item.on',
      campaign: '.camp-node.open, .camp-node:not(:disabled)',
      skirmish: '#btn-skirmish-enter',
      custom: '#board-stage',
      guide: '.back-btn',
      settings: '.back-btn',
      war: '#board-stage',
      result: '#btn-next-stage:not(.hidden), #btn-replay-same',
    }[name];
    document.querySelector(`[data-screen="${name}"] ${focus}`)?.focus({ preventScroll: true });
  }

  goBack() {
    if (this.simpleSetup?.guide?.open) { this.simpleSetup.guide.dispatchEvent(new Event('cancel', { cancelable: true })); return; }
    const opened = document.querySelector('.screen.active details[open]');
    if (opened && !document.querySelector('dialog[open]')) { opened.open = false; return; }
    if (this.confirmDialog.open) return this._answerConfirm(false);
    if (this.briefingDialog.open) return this.briefingDialog.close();
    if (this.pauseDialog.open) return this._resume();

    if (this.screen === 'war') {
      const panel = $('panel-logistics');
      if (panel.classList.contains('more-open')) return panel.classList.remove('more-open');
      if (this.activeStratagem) {
        this.activeStratagem = null;
        return this._updateBattleUI();
      }
      if (this.state === GAME_STATES.BATTLE) return this._openPause();
      if (this.state === GAME_STATES.DEPLOYMENT) return this._setState(GAME_STATES.LOGISTICS);
      if (this.state === GAME_STATES.LOGISTICS) {
        const dest = this.isCustomMatch ? 'custom' : this.stageId === 'skirmish' ? 'skirmish' : 'campaign';
        return this._confirm('confirm.leave', () => this._leaveWar(dest));
      }
      return undefined;
    }

    if (this.returnToPause) {
      this.returnToPause = false;
      this.show('war');
      return this._openPause();
    }
    if (this.screen === 'result') return this._leaveWar('menu');
    if (this.screen !== 'menu') return this.show('menu');
    return undefined;
  }

  _leaveWar(screen) {
    soundEngine.leaveBattle();
    this.engine = null;
    this.activeStratagem = null;
    this.lastResult = null;
    this.state = GAME_STATES.MENU;
    this.returnToPause = false;
    this._hideBanner();
    this.show(screen);
  }

  _confirm(key, onConfirm, onCancel = null) {
    this.onConfirm = onConfirm;
    this.onCancel = onCancel;
    $('confirm-message').textContent = t(key);
    this.confirmDialog.showModal();
    $('btn-confirm-cancel').focus();
  }

  _answerConfirm(yes) {
    const action = yes ? this.onConfirm : this.onCancel;
    this.onConfirm = this.onCancel = null;
    this.confirmDialog.close();
    action?.();
  }

  _openPause() {
    soundEngine.play('order.pause');
    this.battlePaused = true;
    this._updateBattleUI();
    this.pauseDialog.showModal();
    $('btn-p-resume').focus();
  }

  _resume() {
    soundEngine.play('order.resume');
    this.pauseDialog.close();
    this.battlePaused = false;
    this._updateBattleUI();
    this.boardStage.focus({ preventScroll: true });
  }

  _retreat() {
    if (this.engine && !this.engine.finished) this.engine._finishBattle(FACTIONS.CHU, 'DEFEAT');
  }

  _bindScreens() {
    const menu = document.querySelectorAll('.menu-item');
    menu.forEach((item) => {
      const highlight = () => {
        menu.forEach((other) => other.classList.toggle('on', other === item));
        const desc = $('menu-desc');
        desc.dataset.i18n = item.dataset.desc;
        desc.textContent = t(item.dataset.desc);
      };
      item.addEventListener('focus', highlight);
      item.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse') item.focus({ preventScroll: true });
      });
      item.addEventListener('click', () => {
        highlight();
        this.watchSetup = item.dataset.go === 'watch';
        this.show(this.watchSetup ? 'custom' : item.dataset.go);
      });
    });

    document.querySelectorAll('.back-btn').forEach((btn) => btn.addEventListener('click', () => this.goBack()));

    const seedInput = $('seed-input');
    seedInput.addEventListener('input', () => {
      this.skirmishSeed = seedInput.value.trim().toUpperCase();
      clearTimeout(this.previewTimer);
      this.previewTimer = setTimeout(() => this._renderSkirmish(), 220);
    });
    seedInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('btn-skirmish-enter').click();
    });
    $('btn-reroll').addEventListener('click', () => {
      this.skirmishSeed = createSeedCode('CHU');
      this._renderSkirmish();
    });
    $('btn-skirmish-enter').addEventListener('click', () => {
      if (!SEED_PATTERN.test(this.skirmishSeed)) return this._renderSkirmish();
      soundEngine.playGong();
      return this._startStage('skirmish', this.skirmishSeed);
    });

    document.querySelectorAll('[data-lang]').forEach((btn) => btn.addEventListener('click', () => i18n.setLang(btn.dataset.lang)));
    document.querySelectorAll('[data-quality]').forEach((btn) =>
      btn.addEventListener('click', () => {
        this.settings.quality = btn.dataset.quality;
        this.board.setQuality(this.settings.quality);
        saveSettings(this.settings);
        this._syncSettings();
      })
    );
    $('range-volume').addEventListener('input', (e) => {
      this.settings.volume = Number(e.target.value);
      soundEngine.setVolume(this.settings.volume / 100);
      saveSettings(this.settings);
      this._syncSettings();
    });
    $('range-volume').addEventListener('change', () => soundEngine.play('order.select'));
    $('range-music').addEventListener('input', (e) => {
      this.settings.musicVolume = Number(e.target.value);
      soundEngine.setMusicVolume(this.settings.musicVolume / 100);
      saveSettings(this.settings);
      this._syncSettings();
    });

    $('btn-watch-replay').addEventListener('click', () => {
      if (!this.lastReplayInputs) return;
      if (this.watchMode) return this._startWatchBattle(this.seed);
      soundEngine.playWarDrum(1.0);
      this._launchBattle(this.lastReplayInputs);
    });
    $('btn-replay-same').addEventListener('click', () => {
      if (this.watchMode) return this._startWatchBattle(this.seed);
      if (this.isCustomMatch) this._startCustomBattle(this.seed);
      else this._startStage(this.stageId, this.seed);
    });
    $('btn-replay-new').addEventListener('click', () => {
      const nextSeed = createSeedCode('CHU');
      if (this.watchMode) return this._startWatchBattle(nextSeed);
      if (this.isCustomMatch) this._startCustomBattle(nextSeed);
      else this._startStage(this.stageId, nextSeed);
    });
    $('btn-next-stage').addEventListener('click', () => {
      const next = CAMPAIGN_STAGES[stageIndex(this.stageId) + 1];
      if (!next) return;
      this._leaveWar('campaign');
      this._openBriefing(next.id);
    });
    $('btn-brief-enter').addEventListener('click', () => {
      this.briefingDialog.close();
      soundEngine.playGong();
      this._startStage(this.pendingStage, createSeedCode('CHU'));
    });
    $('btn-brief-close').addEventListener('click', () => this.briefingDialog.close());
    $('btn-result-menu').addEventListener('click', () => this._leaveWar('menu'));

    $('btn-confirm-ok').addEventListener('click', () => this._answerConfirm(true));
    $('btn-confirm-cancel').addEventListener('click', () => this._answerConfirm(false));

    $('btn-p-resume').addEventListener('click', () => this._resume());
    for (const [id, screen] of [['btn-p-guide', 'guide'], ['btn-p-settings', 'settings']]) {
      $(id).addEventListener('click', () => {
        this.pauseDialog.close();
        this.returnToPause = true;
        this.show(screen);
      });
    }
    $('btn-p-retreat').addEventListener('click', () => {
      this.pauseDialog.close();
      this._confirm('confirm.retreat', () => this._retreat(), () => this._openPause());
    });
    $('btn-p-menu').addEventListener('click', () => {
      this.pauseDialog.close();
      this._confirm('confirm.leave', () => this._leaveWar('menu'), () => this._openPause());
    });

    // Back gestures that arrive as a dialog cancel follow the same path as Escape.
    for (const dialog of [this.pauseDialog, this.confirmDialog, this.briefingDialog]) {
      dialog.addEventListener('cancel', (e) => {
        e.preventDefault();
        this.goBack();
      });
    }
  }

  _bindWarTable() {
    $('watch-camera').addEventListener('change', (e) => { this.watchCamera = e.target.value; });
    for (const side of ['han', 'chu']) $('watch-vision-' + side).addEventListener('change', (e) => { if (side === 'han') this.watchShowHan = e.target.checked; else this.watchShowChu = e.target.checked; });
    $('watch-same').addEventListener('click', () => this._startWatchBattle(this.seed));
    $('watch-new').addEventListener('click', () => this._startWatchBattle(createSeedCode('AI')));
    $('watch-swap').addEventListener('click', () => this._startWatchBattle(this.seed, true));
    $('watch-setup').addEventListener('click', () => this._leaveWar('custom'));
    $('reserve-buy').addEventListener('click', () => this._buyReserve());
    $('reserve-clear').addEventListener('click', () => { this.hanReserveRosters = []; this._updateLogisticsUI(); });
    for (let i = 0; i < 2; i++) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'ink-btn';
      button.dataset.reserveGroup = i;
      button.addEventListener('click', () => { this.pendingReserve = this.pendingReserve === i ? null : i; this._showBanner('reserve.choose_edge'); });
      $('reserve-call-buttons').append(button);
    }
    $('btn-zoom-in').addEventListener('click', () => this.board.zoomBy(1.3));
    $('btn-zoom-out').addEventListener('click', () => this.board.zoomBy(1 / 1.3));
    $('btn-zoom-fit').addEventListener('click', () => this.board.fit());
    $('btn-jump-fight').addEventListener('click', () => this._jumpToFighting());
    $('btn-toggle-ledger').addEventListener('click', () => this._toggleLedger());

    const minimap = $('battle-minimap');
    let minimapPanning = false;
    const panFromMinimap = (e) => {
      if (!this.stage) return;
      const rect = minimap.getBoundingClientRect();
      const gx = Math.max(0, Math.min(GRID_COLS, ((e.clientX - rect.left) / rect.width) * GRID_COLS));
      const gy = Math.max(0, Math.min(GRID_ROWS, ((e.clientY - rect.top) / rect.height) * GRID_ROWS));
      this.board.centerOn(gx, gy, Math.max(this.board.zoom, 1.65));
    };
    minimap.addEventListener('pointerdown', (e) => {
      minimapPanning = true;
      minimap.setPointerCapture(e.pointerId);
      panFromMinimap(e);
    });
    minimap.addEventListener('pointermove', (e) => {
      if (minimapPanning) panFromMinimap(e);
    });
    minimap.addEventListener('pointerup', () => { minimapPanning = false; });
    minimap.addEventListener('pointercancel', () => { minimapPanning = false; });

    document.querySelectorAll('[data-deploy-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.deployMode = btn.dataset.deployMode;
        document.querySelectorAll('[data-deploy-mode]').forEach((b) => b.classList.toggle('on', b === btn));
      });
    });
    document.querySelectorAll('[data-preset-save]').forEach((btn) => {
      btn.addEventListener('click', () => this._saveFormation(btn.dataset.presetSave));
    });
    document.querySelectorAll('[data-preset-load]').forEach((btn) => {
      btn.addEventListener('click', () => this._loadFormation(btn.dataset.presetLoad));
    });

    $('btn-more').addEventListener('click', () => $('panel-logistics').classList.add('more-open'));
    document.querySelector('.more-close').addEventListener('click', () => $('panel-logistics').classList.remove('more-open'));

    $('btn-new-seed').addEventListener('click', () => {
      soundEngine.playGong();
      this._startStage(this.stageId, createSeedCode('CHU'));
    });
    $('btn-scout').addEventListener('click', () => this._buyScouts());
    $('btn-reset-army').addEventListener('click', () => {
      this.hanReserveRosters = [];
      this.recruited = this._emptyCounts();
      this.hanDeployments = [];
      this._updateLogisticsUI();
    });
    document.querySelectorAll('.day-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.besiegeDays = Number(btn.dataset.days) || 0;
        this._applyBesiegePreviewToGates();
        this._updateLogisticsUI();
        soundEngine.playTokenPlace();
      });
    });
    $('btn-dam').addEventListener('click', () => {
      if (this.engine?.activateStratagem('DAM')) {
        soundEngine.playGateBreach();
        this._updateBattleUI();
      }
    });
    $('btn-to-deploy').addEventListener('click', () => {
      if (this._getTotalRecruited() === 0 || this.selectedStratagems?.size !== 5) return;
      this._reconcileDeploymentsWithRoster();
      if (!this.hanDeployments.length) this._autoDeployHan();
      this._setState(GAME_STATES.DEPLOYMENT);
      soundEngine.play('order.deploy.confirm');
    });

    $('btn-auto-deploy').addEventListener('click', () => {
      this._autoDeployHan();
      soundEngine.playTokenPlace();
    });
    $('btn-clear-deploy').addEventListener('click', () => {
      this.hanDeployments = [];
      this.selectedUnitId = null;
      soundEngine.play('order.deploy.remove');
      this._updateDeploymentUI();
    });
    $('btn-take-back').addEventListener('click', () => {
      const unit = this.hanDeployments.find((u) => u.id === this.selectedUnitId);
      if (unit) this._removeDeploymentAt(unit.col, unit.row);
    });
    $('btn-start-battle').addEventListener('click', () => {
      if (this.hanDeployments.length > 0 && this.selectedStratagems.size === 5) this._launchBattle();
    });

    $('btn-pause').addEventListener('click', () => this._togglePause());
    for (const [id, speed] of [['btn-speed-05x', 0.5], ['btn-speed-1x', 1], ['btn-speed-2x', 2], ['btn-speed-4x', 4]]) {
      $(id).addEventListener('click', () => {
        this.battleSpeed = speed;
        soundEngine.play('order.speed', { pitch: 0.85 + speed * 0.1 });
        this.battlePaused = false;
        this._updateBattleUI();
      });
    }
    $('btn-order-advance').addEventListener('click', () => this._issueSelectedOrder({ kind: 'ADVANCE' }));
    $('btn-order-hold').addEventListener('click', () => this._issueSelectedOrder({ kind: 'HOLD' }));
    $('btn-order-retreat').addEventListener('click', () => this._issueSelectedOrder({ kind: 'FALL_BACK' }));
    $('btn-order-clear').addEventListener('click', () => {
      this.selectedBattleIds.clear();
      this._updateBattleUI();
    });
    $('btn-retreat').addEventListener('click', () => this._confirm('confirm.retreat', () => this._retreat()));
    $('targeting-banner').addEventListener('click', () => {
      this.activeStratagem = null;
      this._updateBattleUI();
    });
  }

  _togglePause() {
    this.battlePaused = !this.battlePaused;
    soundEngine.play(this.battlePaused ? 'order.pause' : 'order.resume');
    this._updateBattleUI();
  }

  _toggleLedger() {
    this.ledgerHidden = !this.ledgerHidden;
    document.querySelector('.war-layout').classList.toggle('ledger-hidden', this.ledgerHidden);
    $('btn-toggle-ledger').textContent = t(this.ledgerHidden ? 'war.show_ledger' : 'war.hide_ledger');
  }

  // Keyboard, right click and gamepad

  _bindInput() {
    window.addEventListener('keydown', (e) => { this.inputDevice = 'keyboard'; this._syncHints(); this._onKey(e); });
    this.boardStage.addEventListener('blur', () => {
      this.keyboardCursor = false;
    });
    // A long press on a touch screen also fires contextmenu, which must not act as Back.
    document.addEventListener('pointerdown', (e) => {
      this.lastPointerType = e.pointerType;
      this.inputDevice = e.pointerType === 'touch' ? 'touch' : 'mouse';
      this._syncHints();
    }, true);
    document.addEventListener('contextmenu', (e) => {
      if (e.target.tagName === 'INPUT') return;
      e.preventDefault();
    });
  }

  _focusables() {
    const root = document.querySelector('dialog[open]') || document.querySelector('.screen.active');
    return [...root.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]')].filter((el) => el.getClientRects().length);
  }

  _onKey(e) {
    if (this.screen === 'result' && this.resultScene.isPlayingIntro()) {
      e.preventDefault();
      this.resultScene.skip();
      return undefined;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (this.battleOrderMode || this.pendingCommand || this.activeStratagem) {
        this.battleOrderMode = null;
        this.pendingCommand = null;
        this.activeStratagem = null;
        this.orderGhostSlots = null;
        this.orderDragLine = null;
        this._hideBanner();
        this._updateBattleUI();
        return undefined;
      }
      this.goBack();
      return undefined;
    }
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) || e.target.isContentEditable || e.ctrlKey || e.metaKey || e.altKey) return undefined;

    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const step = {
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      w: [0, -1],
      s: [0, 1],
      a: [-1, 0],
      d: [1, 0],
    }[key];
    const inWar = this.screen === 'war' && !document.querySelector('dialog[open]');

    if (inWar) {
      if (this.state === GAME_STATES.BATTLE && !this.watchMode) {
        if (key === 'Tab') { e.preventDefault(); return this._cycleBattleType(); }
        if (key === '1') { e.preventDefault(); return this._onBottomOrderClick('MOVE'); }
        if (key === '2') { e.preventDefault(); return this._onBottomOrderClick('ATTACK_MOVE'); }
        if (key === '3') { e.preventDefault(); return this._onBottomOrderClick('HOLD'); }
        if (key === '4') { e.preventDefault(); return this._onBottomOrderClick('FALL_BACK'); }
      } else if (/^[1-5]$/.test(key)) { e.preventDefault(); return this._selectColumn(Number(key)); }
      if (key === 'h' && this.state === GAME_STATES.BATTLE) return this._signalColumn();
      if (key === '+' || key === '=') return this.board.zoomBy(1.25);
      if (key === '-') return this.board.zoomBy(1 / 1.25);
      if (key === '0') return this.board.fit();
      if (key === 'l') return this._toggleLedger();
      if (key === ' ' && this.state === GAME_STATES.BATTLE && e.target.tagName !== 'BUTTON') {
        e.preventDefault();
        return this._togglePause();
      }
      if (document.activeElement === this.boardStage) {
        if (step) {
          e.preventDefault();
          return this._moveCursor(step[0], step[1]);
        }
        if (key === 'Enter' || key === ' ') {
          e.preventDefault();
          this.keyboardCursor = true;
          return this._tapCell(this.cursor);
        }
        if (key === 'Delete' || key === 'Backspace') {
          e.preventDefault();
          if (this.state === GAME_STATES.DEPLOYMENT) this._removeDeploymentAt(this.cursor.col, this.cursor.row);
          return undefined;
        }
      }
    }

    if (step) {
      e.preventDefault();
      const items = this._focusables();
      if (!items.length) return undefined;
      const index = items.indexOf(document.activeElement);
      const next = index === -1 ? 0 : index + (step[0] + step[1] > 0 ? 1 : -1);
      items[(next + items.length) % items.length].focus();
    }
    return undefined;
  }

  // Arrows follow the screen, so they turn with the table in a tall view.
  _moveCursor(dx, dy) {
    const portrait = this.board.proj?.portrait;
    const dcol = portrait ? -dy : dx;
    const drow = portrait ? dx : dy;
    this.cursor = {
      col: Math.max(0, Math.min(GRID_COLS - 1, this.cursor.col + dcol)),
      row: Math.max(0, Math.min(GRID_ROWS - 1, this.cursor.row + drow)),
    };
    this.keyboardCursor = true;
    this.hover = null;
    this._peekAt(this.cursor);
    this.board.reveal(this.cursor.col, this.cursor.row);
  }

  _pollGamepad(now) {
    const pad = navigator.getGamepads?.()[0];
    if (!pad || now < this.padReady) return;
    const down = (i) => pad.buttons[i]?.pressed;
    const [ax = 0, ay = 0] = pad.axes;
    let arrow = null;
    if (down(12) || ay < -0.6) arrow = 'ArrowUp';
    else if (down(13) || ay > 0.6) arrow = 'ArrowDown';
    else if (down(14) || ax < -0.6) arrow = 'ArrowLeft';
    else if (down(15) || ax > 0.6) arrow = 'ArrowRight';

    if (this.screen === 'result' && this.resultScene.isPlayingIntro() && (arrow || down(0) || down(1) || down(9))) {
      this.resultScene.skip();
      this.inputDevice = 'gamepad';
      this._syncHints();
      this.padReady = now + 220;
      return;
    }
    if (arrow && document.activeElement?.tagName === 'SELECT') {
      const select = document.activeElement;
      const delta = arrow === 'ArrowUp' || arrow === 'ArrowLeft' ? -1 : 1;
      select.selectedIndex = Math.max(0, Math.min(select.options.length - 1, select.selectedIndex + delta));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (arrow) (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: arrow, bubbles: true }));
    else if (down(0)) {
      if (document.activeElement?.tagName === 'SELECT') {
        const items = this._focusables(); const index = items.indexOf(document.activeElement);
        items[(index + 1) % items.length]?.focus();
      } else if (document.activeElement === this.boardStage) {
        this.keyboardCursor = true;
        this._tapCell(this.cursor);
      } else document.activeElement?.click();
    } else if (down(1)) this.goBack();
    else if (down(9) && this.screen === 'war' && this.state === GAME_STATES.BATTLE) {
      if (this.pauseDialog.open) this._resume();
      else this._openPause();
    } else if (down(4)) this.board.zoomBy(1 / 1.25);
    else if (down(5)) this.board.zoomBy(1.25);
    else return;
    this.inputDevice = 'gamepad';
    this._syncHints();
    this.padReady = now + 190;
  }

  // Board gestures

  _unitAt(col, row) {
    return this.hanDeployments.find((u) => u.col === col && u.row === row);
  }

  _peekAt(cell) {
    this.peek = cell;
    clearTimeout(this.peekTimer);
    if (coarsePointer()) {
      this.peekTimer = setTimeout(() => {
        this.peek = null;
        this._updateInspector();
      }, PEEK_MS);
    }
    this._updateInspector();
  }

  _hoverCell(cell) {
    this.hover = cell;
    if (!cell) this.peek = null;
    this._updateInspector();
  }

  _tapCell({ col, row }) {
    if (this.screen === 'custom') { this._peekAt({ col, row }); return; }
    this.cursor = { col, row };
    this._peekAt(this.cursor);
    if (this.state === GAME_STATES.DEPLOYMENT && this.pendingPlanTarget !== null && this.pendingPlanTarget !== undefined) {
      const pick = this.pendingPlanTarget;
      const step = this.warPlanDraft.columns.find((c) => c.id === this.selectedColumn).steps[typeof pick === 'object' ? pick.index : pick];
      if (step) { const target = pick.trigger ? step.trigger : step.target; target.x = col + .5; target.y = row + .5; }
      this.pendingPlanTarget = null; this.commandPrep.key = ''; this.commandPrep.sync(); return;
    }

    if (this.state === GAME_STATES.DEPLOYMENT) {
      const existing = this._unitAt(col, row);
      if (existing) {
        this.selectedUnitId = this.selectedUnitId === existing.id ? null : existing.id;
        this._updateDeploymentUI();
        return;
      }
      const selected = this.hanDeployments.find((u) => u.id === this.selectedUnitId);
      if (selected && this._isValidHanDeployTile(col, row, selected.id)) {
        this._moveUnit(selected, col, row);
        this.selectedUnitId = null;
        this._updateDeploymentUI();
        return;
      }
      this.selectedUnitId = null;
      if (this.deployMode === 'group') {
        if (!this._placeGroupAt(col, row, 5)) this._updateDeploymentUI();
      } else if (!this._placeReserveAt(col, row)) {
        this._updateDeploymentUI();
      }
    } else if (this.state === GAME_STATES.BATTLE && this.engine && !this.replayMode) {
      if (this.watchMode) return;
      if (this.pendingReserve !== null && this.pendingReserve !== undefined) {
        if (col <= 2 && this.engine.callReserve?.(this.pendingReserve, row)) this.pendingReserve = null;
        else this._showBanner('reserve.choose_edge');
        return;
      }
      if (this.pendingCommand) {
        const kind = this.pendingCommand;
        const enemy = this.engine.units.find((u) => u.alive && !u.routed && !u.concealed && u.faction === FACTIONS.CHU && Math.hypot(u.x - col - .5, u.y - row - .5) < 1);
        if (kind === 'FOCUS' && !enemy) { this._showBanner('order.reason.not_visible'); return; }
        this.pendingCommand = null;
        this._issueSelectedOrder({ kind, x: col + .5, y: row + .5, targetId: enemy?.id }); return;
      }
      if (this.activeStratagem) {
        if (this.engine.activateStratagem(this.activeStratagem, { x: col + 0.5, y: row + 0.5 })) {
          this.activeStratagem = null;
          this._updateBattleUI();
        }
        return;
      }

      const gx = col + 0.5;
      const gy = row + 0.5;
      let clickedHan = null;
      let bestHanDist = 0.85;
      for (const u of this.engine.units) {
        if (!u.alive || u.fled || u.faction !== FACTIONS.HAN) continue;
        const d = Math.hypot(u.x - gx, u.y - gy);
        if (d < bestHanDist) {
          bestHanDist = d;
          clickedHan = u;
        }
      }
      if (clickedHan) {
        if (this.selectedBattleIds.has(clickedHan.id)) {
          this.selectedBattleIds.clear();
        } else {
          this.selectedBattleIds.clear();
          for (const u of this.engine.units) {
            if (u.alive && !u.fled && u.faction === FACTIONS.HAN && u.type === clickedHan.type && Math.hypot(u.x - clickedHan.x, u.y - clickedHan.y) <= 2.4) {
              this.selectedBattleIds.add(u.id);
            }
          }
          soundEngine.play(this.selectedBattleIds.size > 1 ? 'order.select.group' : 'order.select');
        }
        this._updateBattleUI();
        return;
      }

      if (this.selectedBattleIds.size > 0) {
        let clickedChu = null;
        let bestChuDist = 0.85;
        for (const u of this.engine.units) {
          if (!u.alive || u.routed || u.concealed || u.faction !== FACTIONS.CHU) continue;
          const d = Math.hypot(u.x - gx, u.y - gy);
          if (d < bestChuDist) {
            bestChuDist = d;
            clickedChu = u;
          }
        }
        const selectedUnits = this.engine.units.filter((u) => this.selectedBattleIds.has(u.id) && u.alive && !u.routed);
        if (selectedUnits.length > 0 && selectedUnits.every((u) => u.type === UNIT_TYPES.TREBUCHET)) {
          let aimed = false;
          for (const treb of selectedUnits) {
            if (this.engine.issueArtilleryAim(treb.id, gx, gy)) aimed = true;
          }
          if (aimed) {
            this.fx.spawnImpactRing(gx, gy, UNIT_STATS.TREBUCHET.splashRadius || 1.35, PALETTE.hanAccent);
            soundEngine.playTokenPlace();
          }
        } else if (clickedChu) {
          this._issueSelectedOrder({ kind: 'FOCUS', targetId: clickedChu.id });
        } else {
          this._issueSelectedOrder({ kind: 'MOVE', x: gx, y: gy });
        }
      }
    }
  }

  _secondaryCell(cell) {
    if (cell) this._peekAt(cell);
  }

  _selectBattleType(type) {
    if (!this.engine || this.watchMode || this.state !== GAME_STATES.BATTLE) return;
    const livingHan = this.engine.units.filter((u) => u.faction === FACTIONS.HAN && u.alive && !u.fled);
    if (type === 'ALL') {
      const allSel = livingHan.length > 0 && livingHan.every((u) => this.selectedBattleIds.has(u.id));
      this.selectedBattleIds = allSel ? new Set() : new Set(livingHan.map((u) => u.id));
    } else {
      const ofType = livingHan.filter((u) => u.type === type);
      const exactSel = ofType.length > 0 && ofType.every((u) => this.selectedBattleIds.has(u.id)) && this.selectedBattleIds.size === ofType.length;
      this.selectedBattleIds = exactSel ? new Set() : new Set(ofType.map((u) => u.id));
    }
    soundEngine.play(this.selectedBattleIds.size > 1 ? 'order.select.group' : 'order.select');
    this._updateBattleUI();
  }

  _cycleBattleType() {
    if (!this.engine || this.watchMode) return;
    const livingHan = this.engine.units.filter((u) => u.faction === FACTIONS.HAN && u.alive && !u.fled);
    const present = UNIT_ORDER.filter((tp) => livingHan.some((u) => u.type === tp));
    const ring = ['ALL', ...present];
    if (!ring.length) return;
    this._typeCycleIdx = ((this._typeCycleIdx ?? -1) + 1) % ring.length;
    this._selectBattleType(ring[this._typeCycleIdx]);
  }

  _onBottomOrderClick(kind) {
    if (!this.engine || this.engine.finished || this.replayMode || this.watchMode) return;
    if (this.selectedBattleIds.size === 0) {
      const livingHan = this.engine.units.filter((u) => u.faction === FACTIONS.HAN && u.alive && !u.fled);
      this.selectedBattleIds = new Set(livingHan.map((u) => u.id));
    }
    if (this.selectedBattleIds.size === 0) return;
    if (kind === 'HOLD' || kind === 'FALL_BACK') {
      this.battleOrderMode = null;
      this.pendingCommand = null;
      this.activeStratagem = null;
      this.orderGhostSlots = null;
      this.orderDragLine = null;
      this._hideBanner();
      this._issueSelectedOrder({ kind });
      return;
    }
    this.battleOrderMode = this.battleOrderMode === kind ? null : kind;
    this.pendingCommand = null;
    this.activeStratagem = null;
    this.orderGhostSlots = null;
    this.orderDragLine = null;
    if (this.battleOrderMode) this._showBanner('command.pick_target');
    else this._hideBanner();
    this._updateBattleUI();
  }

  _updateOrderDragPreview(a, b) {
    if (!a || !b || !this.engine || this.selectedBattleIds.size === 0) {
      this.orderGhostSlots = null;
      this.orderDragLine = null;
      return;
    }
    const units = this.engine.units.filter((u) => this.selectedBattleIds.has(u.id) && u.alive && !u.fled && !u.routed);
    if (!units.length) {
      this.orderGhostSlots = null;
      this.orderDragLine = null;
      return;
    }
    const drag = computeDragFormation(a, b, units);
    this.orderGhostSlots = computeFormationSlots(this.engine.stage, units, drag.center.x, drag.center.y, drag.facing, drag.width);
    this.orderDragLine = drag.moved ? { a, b } : null;
  }

  _commitOrderDrag(a, b, moved) {
    this.orderGhostSlots = null;
    this.orderDragLine = null;
    if (!a || !b || !this.engine || this.selectedBattleIds.size === 0) return;
    const units = this.engine.units.filter((u) => this.selectedBattleIds.has(u.id) && u.alive && !u.fled && !u.routed);
    if (!units.length) return;
    const kind = this.battleOrderMode || this.pendingCommand || 'MOVE';
    if (moved) {
      const drag = computeDragFormation(a, b, units);
      this._issueSelectedOrder({ kind, x: drag.center.x, y: drag.center.y, facing: drag.facing, width: drag.width });
    } else {
      let clickedChu = null;
      let bestDist = 0.85;
      for (const u of this.engine.units) {
        if (!u.alive || u.routed || u.concealed || u.faction !== FACTIONS.CHU) continue;
        const d = Math.hypot(u.x - a.x, u.y - a.y);
        if (d < bestDist) { bestDist = d; clickedChu = u; }
      }
      if (clickedChu && (kind === 'ATTACK_MOVE' || !this.battleOrderMode)) {
        this._issueSelectedOrder({ kind: 'FOCUS', targetId: clickedChu.id });
      } else {
        this._issueSelectedOrder({ kind, x: a.x, y: a.y });
      }
    }
    this.battleOrderMode = null;
    this.pendingCommand = null;
    this._hideBanner();
    this._updateBattleUI();
  }

  _doubleTapCell(cell) {
    if (this.state === GAME_STATES.DEPLOYMENT) this._removeDeploymentAt(cell.col, cell.row);
    else if (this.state === GAME_STATES.BATTLE) {
      const squad = this.engine?.units.find((u) => u.alive && u.faction === FACTIONS.HAN && Math.hypot(u.x - cell.col - 0.5, u.y - cell.row - 0.5) < 0.85);
      if (squad) {
        this.selectedBattleIds = new Set(this.engine.units.filter((u) => u.faction === FACTIONS.HAN && u.alive && !u.fled && u.type === squad.type).map((u) => u.id));
        this._updateBattleUI();
      }
      else this._tapCell(cell);
    } else this._tapCell(cell);
  }

  _syncDraftColumns() {
    if (!this.warPlanDraft) return;
    const ids = new Set(this.hanDeployments.map((u) => u.id));
    for (const col of this.warPlanDraft.columns) col.unitIds = col.unitIds.filter((id) => ids.has(id));
    const assigned = new Set(this.warPlanDraft.columns.flatMap((c) => c.unitIds));
    for (const u of this.hanDeployments) if (!assigned.has(u.id)) this.warPlanDraft.columns[columnForType(u.type) - 1].unitIds.push(u.id);
  }

  _selectColumn(id) {
    soundEngine.play('order.select.group');
    this.selectedColumn = id;
    const column = this.state === GAME_STATES.BATTLE ? this.engine?.commandSystem.column(id) : this.warPlanDraft?.columns.find((c) => c.id === id);
    if (column && this.state === GAME_STATES.BATTLE) this.selectedBattleIds = new Set(column.unitIds);
    this.commandPrep.sync(); this.commandBattle.sync();
  }

  _assignColumn(ids) {
    const set = new Set(ids);
    for (const col of this.warPlanDraft.columns) col.unitIds = col.unitIds.filter((id) => !set.has(id));
    this.warPlanDraft.columns.find((c) => c.id === this.selectedColumn).unitIds.push(...set);
    this.commandPrep.sync();
  }

  _boxSelect(a, b) {
    this.selectionBox = null;
    const list = this.state === GAME_STATES.DEPLOYMENT ? this.hanDeployments : this.engine?.units || [];
    const ids = list.filter((u) => u.faction === FACTIONS.HAN && u.alive !== false && !u.fled && u.x >= Math.min(a.x, b.x) && u.x <= Math.max(a.x, b.x) && u.y >= Math.min(a.y, b.y) && u.y <= Math.max(a.y, b.y)).map((u) => u.id);
    if (ids.length) soundEngine.play(ids.length > 1 ? 'order.select.group' : 'order.select');
    if (this.state === GAME_STATES.DEPLOYMENT) this._assignColumn(ids);
    else { this.selectedBattleIds = new Set(ids); this._updateBattleUI(); }
  }

  _paintColumn(a, b) {
    if (!a || !b) return;
    const steps = Math.max(Math.abs(a.col - b.col), Math.abs(a.row - b.row));
    const ids = [];
    for (let i = 0; i <= steps; i++) {
      const amount = steps ? i / steps : 0;
      const unit = this._unitAt(Math.round(a.col + (b.col - a.col) * amount), Math.round(a.row + (b.row - a.row) * amount));
      if (unit) ids.push(unit.id);
    }
    this._assignColumn(ids);
  }

  _commandOrder(kind) {
    if (!this.engine || this.replayMode || this.watchMode) return;
    if (!this.selectedBattleIds.size) this._selectColumn(this.selectedColumn);
    if (['MOVE', 'ATTACK_MOVE', 'FOCUS', 'FLANK_LEFT', 'FLANK_RIGHT', 'CHARGE', 'CLIMB', 'AMBUSH'].includes(kind)) {
      this.pendingCommand = kind; this.activeStratagem = null; this._showBanner('command.pick_target');
    } else this._issueSelectedOrder({ kind, target: { kind: 'COLUMN', columnId: this.guardColumn || 1 } });
  }

  _signalColumn() {
    if (!this.engine || this.replayMode || this.watchMode) return;
    this.engine.signalColumn(this.selectedColumn); soundEngine.playHorn();
  }

  _saveWarPlan() {
    try { localStorage.setItem('sand_war_plan_v1', JSON.stringify({ plan: this.warPlanDraft, placements: this.hanDeployments.map((u) => ({ id: u.id, type: u.type, col: u.col, row: u.row })) })); this._showBanner('command.saved'); } catch { this._showBanner('command.storage_error'); }
  }

  _loadWarPlan() {
    try {
      const saved = JSON.parse(localStorage.getItem('sand_war_plan_v1'));
      if (!validateWarPlan(saved?.plan)) throw new Error('Invalid plan');
      this.warPlanDraft = saved.plan; this.warPlanDraft.faction = FACTIONS.HAN;
      this.warPlanDraft.columns = createWarPlan().columns.map((empty) => this.warPlanDraft.columns.find((col) => col.id === empty.id) || empty);
      for (const col of this.warPlanDraft.columns) col.unitIds = col.unitIds.map((id) => {
        const old = saved.placements.find((p) => p.id === id);
        return old && this.hanDeployments.find((u) => u.type === old.type && u.col === old.col && u.row === old.row)?.id;
      }).filter(Boolean);
      this._syncDraftColumns(); this.commandPrep.key = ''; this.commandPrep.sync();
    } catch { this._showBanner('command.storage_error'); }
  }

  _grabUnit({ col, row }) {
    if (this.screen !== 'war' || this.state !== GAME_STATES.DEPLOYMENT) return false;
    this.dragging = this._unitAt(col, row) || null;
    return Boolean(this.dragging);
  }

  _dragUnit({ x, y }) {
    if (!this.dragging) return;
    this.dragging.x = Math.max(0.4, Math.min(HAN_DEPLOY_MAX_COL + 0.6, x));
    this.dragging.y = Math.max(0.4, Math.min(GRID_ROWS - 0.4, y));
  }

  _dropUnit(cell) {
    const unit = this.dragging;
    this.dragging = null;
    if (!unit) return;
    if (cell && (cell.col !== unit.col || cell.row !== unit.row) && this._isValidHanDeployTile(cell.col, cell.row, unit.id)) {
      this._moveUnit(unit, cell.col, cell.row);
      this.selectedUnitId = null;
      this._updateDeploymentUI();
      return;
    }
    unit.x = unit.col + 0.5;
    unit.y = unit.row + 0.5;
  }

  _moveUnit(unit, col, row) {
    Object.assign(unit, { col, row, x: col + 0.5, y: row + 0.5, deathGround: isDeathGroundTile(this.stage, col, row) });
    soundEngine.playTokenPlace();
    if (unit.deathGround) this.fx.spawnCallout('callout.death_ground', unit.x, unit.y - 0.35, PALETTE.deathGroundGlow);
  }

  // Lists and texts

  _emptyCounts() {
    const counts = {};
    for (const type of UNIT_ORDER) counts[type] = 0;
    return counts;
  }

  // Rows are built once and updated in place, so focus stays on the button being pressed.
  _buildUnitLists() {
    this.recruitRows = {};
    this.reserveChips = {};

    for (const type of UNIT_ORDER) {
      const portrait = unitPortrait(type);
      const counters = UNIT_COUNTERS[type] || { beats: [], fears: [] };
      const counterMarkup = `
        <div class="unit-counters">
          <span class="counter-pair beats" data-counter-kind="beats">▲${counters.beats.slice(0, 2).map((id) => iconSvg(id, 12)).join('')}</span>
          <span class="counter-pair fears" data-counter-kind="fears">▼${counters.fears.slice(0, 2).map((id) => iconSvg(id, 12)).join('')}</span>
        </div>`;
      const row = document.createElement('div');
      row.className = 'unit-row';
      row.innerHTML = `
        <img class="unit-portrait" src="${portrait}" alt="">
        <div class="unit-info">
          <div class="unit-name"></div>
          <div class="unit-cost"></div>
          <div class="unit-role"></div>
          ${counterMarkup}
        </div>
        <div class="stepper">
          <button class="step-btn step-minus">−</button>
          <span class="step-count"></span>
          <button class="step-btn step-plus">+</button>
        </div>`;
      const refs = {
        root: row,
        name: row.querySelector('.unit-name'),
        cost: row.querySelector('.unit-cost'),
        role: row.querySelector('.unit-role'),
        beatsBadge: row.querySelector('[data-counter-kind="beats"]'),
        fearsBadge: row.querySelector('[data-counter-kind="fears"]'),
        count: row.querySelector('.step-count'),
        minus: row.querySelector('.step-minus'),
        plus: row.querySelector('.step-plus'),
      };
      refs.minus.addEventListener('click', () => {
        if (this.recruited[type] <= this._reservedTypeCounts()[type]) return;
        this.recruited[type]--;
        soundEngine.playTokenPlace();
        this._updateLogisticsUI();
      });
      refs.plus.addEventListener('click', () => {
        if (this._getRemainingGold() < UNIT_STATS[type].goldCost) return;
        this.recruited[type]++;
        soundEngine.playTokenPlace();
        this._updateLogisticsUI();
      });
      $('recruit-list').appendChild(row);
      this.recruitRows[type] = refs;

      const chip = document.createElement('button');
      chip.className = 'reserve-item';
      chip.innerHTML = `<img class="unit-portrait" src="${portrait}" alt=""><span class="unit-name"></span>${counterMarkup}<strong></strong>`;
      chip.addEventListener('click', () => {
        this.selectedReserveType = type;
        this.selectedUnitId = null;
        this._updateDeploymentUI();
      });
      $('reserve-tray').appendChild(chip);
      this.reserveChips[type] = {
        button: chip,
        name: chip.querySelector('.unit-name'),
        beatsBadge: chip.querySelector('[data-counter-kind="beats"]'),
        fearsBadge: chip.querySelector('[data-counter-kind="fears"]'),
        count: chip.querySelector('strong'),
      };
    }
  }

  _translate() {
    for (const type of UNIT_ORDER) {
      const s = UNIT_STATS[type];
      this.recruitRows[type].name.textContent = t(s.nameKey);
      this.recruitRows[type].role.textContent = t(s.roleKey);
      this.recruitRows[type].cost.textContent = `${s.goldCost} ${t('logistics.gold_short')} · ${s.provisionsCost} ${t('logistics.prov_short')}`;
      this.reserveChips[type].name.textContent = t(s.nameKey);

      const cInfo = UNIT_COUNTERS[type] || { beats: [], fears: [] };
      const labelFor = (id) => (UNIT_STATS[id] ? t(UNIT_STATS[id].nameKey) : t(`counter.target.${id}`));
      const beatsTip = `${t('counter.beats')}: ${cInfo.beats.map(labelFor).join(', ')}`;
      const fearsTip = `${t('counter.fears')}: ${cInfo.fears.map(labelFor).join(', ')}`;
      this.recruitRows[type].beatsBadge.title = beatsTip;
      this.recruitRows[type].fearsBadge.title = fearsTip;
      this.reserveChips[type].beatsBadge.title = beatsTip;
      this.reserveChips[type].fearsBadge.title = fearsTip;
    }
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const label = t(el.dataset.i18nTitle);
      el.title = label;
      el.setAttribute('aria-label', label);
    });
    this.boardStage.setAttribute('aria-label', t('war.board_label'));
    $('btn-toggle-ledger').textContent = t(this.ledgerHidden ? 'war.show_ledger' : 'war.hide_ledger');
    $('menu-seed').textContent = this.skirmishSeed;
    this._renderCampaign();
    if (this.briefingDialog.open) this._fillBriefing();
    this._renderGuide();
    this._syncSettings();
    this._syncHeader();
    if (this.screen === 'skirmish') this._renderSkirmish();
    if (this.screen === 'custom') this._renderCustom();
    if (this.state === GAME_STATES.LOGISTICS) this._updateLogisticsUI();
    if (this.state === GAME_STATES.DEPLOYMENT) this._updateDeploymentUI();
    if (this.state === GAME_STATES.BATTLE) this._updateBattleUI();
    if (this.screen === 'result' && this.lastResult) this._renderResult(this.lastResult, { replayIntro: false });
    if (this._bannerKey) $('battle-banner').textContent = t(this._bannerKey);
    this._syncObjectiveBar();
    this._updateInspector();
    this.simpleSetup?.sync();
  }

  _renderCampaign() {
    renderCampaign($('campaign-board'), this.progress, {
      onPick: (id) => this._openBriefing(id),
      onReset: () =>
        this._confirm('confirm.reset_campaign', () => {
          this.progress = resetProgress();
          this._renderCampaign();
        }),
    });
  }

  _openBriefing(id) {
    if (!isUnlocked(this.progress, id)) { soundEngine.play('ui.campaign.locked'); return; }
    const chapter = CAMPAIGN_STAGES[stageIndex(id)]?.campaign?.chapter;
    if (chapter !== this.audioChapter) { soundEngine.play('ui.campaign.chapter'); this.audioChapter = chapter; }
    soundEngine.play('ui.campaign.battle');
    this.pendingStage = id;
    this._fillBriefing();
    this.briefingDialog.showModal();
    $('briefing-body').scrollTop = 0;
    $('btn-brief-enter').focus({ preventScroll: true });
  }

  _fillBriefing() {
    renderBriefing($('briefing-body'), CAMPAIGN_STAGES[stageIndex(this.pendingStage)], this.progress);
  }

  _renderGuide() {
    $('terrain-list').innerHTML = GUIDE_TERRAIN.map(
      (terrain) => `<div><dt>${t(TERRAIN_CONFIG[terrain].nameKey)}</dt><dd>${t(TERRAIN_CONFIG[terrain].descKey)}</dd></div>`
    ).join('');
  }

  _syncSettings() {
    document.querySelectorAll('[data-lang]').forEach((btn) => btn.classList.toggle('on', btn.dataset.lang === i18n.getLang()));
    document.querySelectorAll('[data-quality]').forEach((btn) => btn.classList.toggle('on', btn.dataset.quality === this.settings.quality));
    $('range-volume').value = this.settings.volume;
    $('range-volume').setAttribute('aria-label', t('settings.volume'));
    $('range-music').value = this.settings.musicVolume;
    $('range-music').setAttribute('aria-label', t('settings.music'));
    $('music-value').textContent = this.settings.musicVolume + '%';
    $('volume-value').textContent = `${this.settings.volume}%`;
  }

  _renderSkirmish() {
    const valid = SEED_PATTERN.test(this.skirmishSeed);
    const input = $('seed-input');
    if (input.value.trim().toUpperCase() !== this.skirmishSeed) input.value = this.skirmishSeed;
    input.setAttribute('aria-invalid', String(!valid));
    $('seed-error').textContent = valid ? '' : t('skirmish.seed_error');
    $('btn-skirmish-enter').disabled = !valid;
    if (!valid) return;
    $('menu-seed').textContent = this.skirmishSeed;
    if (this.screen !== 'skirmish') return;

    const canvas = $('skirmish-mini');
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const density = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * density;
    canvas.height = height * density;
    const g = canvas.getContext('2d');
    g.setTransform(density, 0, 0, density, 0, 0);
    const { stage } = buildScenario('skirmish', this.skirmishSeed);
    const proj = createProjection(width, height);
    paintTerrain(g, stage, proj, `preview|${this.skirmishSeed}`);
    drawGates(g, stage.gates, proj, density);
    drawFlag(g, stage, proj, 0);
  }

  _bindCustom() {
    $('custom-toggle-controls').addEventListener('click', () => { document.querySelector('[data-screen="custom"]').classList.toggle('controls-hidden'); this.board.needsLayout = true; });
    $('custom-zoom-in').addEventListener('click', () => this.board.zoomBy(1.3));
    $('custom-zoom-out').addEventListener('click', () => this.board.zoomBy(1 / 1.3));
    $('custom-zoom-fit').addEventListener('click', () => this.board.fit());
    this.customOptionInputs = {};
    for (const [field, choices] of [['preset', CUSTOM_PRESETS], ['weather', CUSTOM_WEATHER], ['timeOfDay', CUSTOM_TIMES], ['objective', CUSTOM_OBJECTIVES], ['enemyTemper', COMMAND_TEMPER], ['hanReserveGroups', null], ['chuReserveGroups', null]]) {
      const label = document.createElement('label'); const text = document.createElement('span'); text.dataset.i18n = `custom.field.${field}`; label.append(text);
      const input = document.createElement(choices ? 'select' : 'input'); input.className = choices ? 'custom-select' : 'custom-num';
      if (choices) for (const value of choices) { const option = document.createElement('option'); option.value = value; option.dataset.i18n = `customChoice.${value}`; input.append(option); }
      else { input.type = 'number'; input.min = '0'; input.max = '2'; }
      input.addEventListener('change', () => { this.customCfg[field] = choices ? input.value : Math.max(0, Math.min(2, Number(input.value) || 0)); this._renderCustom(); });
      label.append(input); $('custom-extra-options').append(label); this.customOptionInputs[field] = input;
    }
    const watchLabel = document.createElement('label'); const watchSpan = document.createElement('span'); watchSpan.dataset.i18n = 'custom.field.attackerTemper';
    const watchTemper = document.createElement('select'); watchTemper.className = 'custom-select';
    for (const temper of COMMAND_TEMPER) { const option = document.createElement('option'); option.value = temper; option.dataset.i18n = `customChoice.${temper}`; watchTemper.append(option); }
    watchTemper.addEventListener('change', () => { this.customCfg.attackerTemper = watchTemper.value; this._renderCustom(); });
    watchLabel.append(watchSpan, watchTemper); $('watch-setup-options').append(watchLabel); this.watchTemperInput = watchTemper;
    const mirrorLabel = document.createElement('label'); const mirror = document.createElement('input'); mirror.type = 'checkbox';
    mirror.addEventListener('change', () => { this.customCfg.mirror = mirror.checked; this._renderCustom(); });
    const mirrorText = document.createElement('span'); mirrorText.dataset.i18n = 'watch.mirror'; mirrorLabel.append(mirror, mirrorText); $('custom-extra-options').append(mirrorLabel); this.watchMirrorInput = mirror;
    i18n.applyToDOM($('watch-setup-options'));
    i18n.applyToDOM($('custom-extra-options'));
    const brushList = [
      TERRAIN.PLAIN,
      TERRAIN.FOREST,
      TERRAIN.HILL,
      TERRAIN.RIVER,
      TERRAIN.FORD,
      TERRAIN.MOAT,
      TERRAIN.STAIRS,
      TERRAIN.WALL,
      TERRAIN.GATE,
      'FLAG',
      ...AMBUSH_KINDS.map((kind) => `AMBUSH:${kind}`),
      'AMBUSH:ERASE',
    ];
    const brushBar = $('custom-brushes');
    brushBar.innerHTML = '';
    this.customBrushBtns = {};
    for (const b of brushList) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'seg-btn';
      btn.dataset.brush = b;
      brushBar.appendChild(btn);
      this.customBrushBtns[b] = btn;
      btn.addEventListener('click', () => {
        this.customBrush = b;
        this._syncCustomBrushes();
      });
    }

    document.querySelectorAll('[data-custom-source]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.customSource === 'EDITOR' && this.customCfg.source !== 'EDITOR' && this.customPreview) {
          this.customCfg.grid = this.customPreview.stage.grid.map((row) => row.slice());
          this.customCfg.flagPos = { ...this.customPreview.stage.flagPos };
          this.customCfg.ambushSpots = this.customPreview.stage.ambushSpots.map((spot) => ({ ...spot }));
          this.customCfg.mirror = false;
        }
        this.customCfg.source = btn.dataset.customSource;
        this._renderCustom();
      });
    });

    $('custom-seed').addEventListener('input', (e) => {
      this.customCfg.seed = e.target.value.trim().toUpperCase();
      this._renderCustom();
    });
    $('btn-custom-reroll').addEventListener('click', () => {
      this.customCfg.seed = createSeedCode('CHU');
      this._renderCustom();
      soundEngine.playTokenPlace();
    });
    $('custom-stage-select').addEventListener('change', (e) => {
      this.customCfg.stageId = e.target.value;
      this._renderCustom();
    });
    $('custom-han-gold').addEventListener('change', (e) => {
      this.customCfg.playerGold = Math.max(200, Math.min(4000, Number(e.target.value) || 1200));
      this._renderCustom();
    });
    $('custom-han-prov').addEventListener('change', (e) => {
      this.customCfg.playerProvisions = Math.max(100, Math.min(2000, Number(e.target.value) || 550));
      this._renderCustom();
    });
    $('custom-chu-gold').addEventListener('change', (e) => {
      this.customCfg.enemyBudget = Math.max(200, Math.min(4000, Number(e.target.value) || 1200));
      this._renderCustom();
    });
    $('custom-ai-diff').addEventListener('change', (e) => {
      this.customCfg.aiDiff = e.target.value;
      this._renderCustom();
    });
    $('custom-doctrine').addEventListener('change', (e) => {
      this.customCfg.doctrineId = e.target.value;
      this._renderCustom();
    });
    $('btn-custom-reset-map').addEventListener('click', () => {
      const blank = createBlankCustomGrid();
      this.customCfg.grid = blank.grid;
      this.customCfg.flagPos = blank.flagPos;
      this._renderCustom();
      soundEngine.playTokenPlace();
    });

    const edCanvas = $('custom-editor-canvas');
    const paintAt = (e) => {
      const rect = edCanvas.getBoundingClientRect();
      const col = Math.max(0, Math.min(GRID_COLS - 1, Math.floor(((e.clientX - rect.left) / rect.width) * GRID_COLS)));
      const row = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor(((e.clientY - rect.top) / rect.height) * GRID_ROWS)));
      if (this.customBrush === 'FLAG') {
        if (col > HAN_DEPLOY_MAX_COL) this.customCfg.flagPos = { col, row };
      } else {
        this.customCfg.grid[row][col] = this.customBrush;
      }
      this._renderCustom();
    };
    edCanvas.addEventListener('pointerdown', (e) => {
      this._customPainting = true;
      paintAt(e);
    });
    window.addEventListener('pointermove', (e) => {
      if (this._customPainting && this.screen === 'custom' && this.customCfg.source === 'EDITOR') paintAt(e);
    });
    window.addEventListener('pointerup', () => {
      this._customPainting = false;
    });

    $('btn-custom-copy').addEventListener('click', () => {
      const code = $('custom-share-code').value;
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(code).catch(() => {});
      $('custom-share-status').textContent = t('custom.share_copied');
    });
    $('btn-custom-import').addEventListener('click', () => {
      const decoded = decodeCustomShareCode($('custom-share-code').value);
      if (!decoded) {
        $('custom-share-status').textContent = t('custom.share_invalid');
        return;
      }
      const blank = createBlankCustomGrid();
      this.customCfg = {
        ...decoded,
        grid: decoded.grid || this.customCfg.grid || blank.grid,
      };
      $('custom-share-status').textContent = '';
      this._renderCustom();
      soundEngine.playGong();
    });
    $('btn-custom-launch').addEventListener('click', () => {
      soundEngine.playGong();
      if (this.watchSetup) this._startWatchBattle();
      else this._startCustomBattle();
    });
  }

  _syncCustomBrushes() {
    if (!this.customBrushBtns) return;
    for (const [b, btn] of Object.entries(this.customBrushBtns)) {
      btn.classList.toggle('on', b === this.customBrush);
      btn.textContent = b === 'FLAG' ? t('custom.brush_flag') : b.startsWith('AMBUSH:') ? t(b === 'AMBUSH:ERASE' ? 'custom.erase_ambush' : `ambush.${b.slice(7)}`) : t(TERRAIN_CONFIG[b].nameKey);
    }
  }

  _syncCustomShareCode() {
    $('custom-share-code').value = encodeCustomShareCode(this.customCfg);
  }

  _renderCustom() {
    $('watch-setup-options').classList.toggle('hidden', !this.watchSetup);
    this.watchTemperInput.value = this.customCfg.attackerTemper || 'BALANCED'; this.watchMirrorInput.checked = Boolean(this.customCfg.mirror);
    const title = document.querySelector('[data-screen="custom"] .topbar-title'); title.dataset.i18n = this.watchSetup ? 'menu.watch' : 'menu.custom'; title.textContent = t(title.dataset.i18n);
    const launch = $('btn-custom-launch').querySelector('[data-i18n]'); launch.dataset.i18n = this.watchSetup ? 'watch.start' : 'custom.launch'; launch.textContent = t(launch.dataset.i18n);
    const src = this.customCfg.source;
    document.querySelectorAll('[data-custom-source]').forEach((btn) => btn.classList.toggle('on', btn.dataset.customSource === src));
    $('custom-seeded-box').classList.remove('hidden');
    $('custom-campaign-box').classList.toggle('hidden', src !== 'CAMPAIGN');
    $('custom-editor-box').classList.toggle('hidden', src !== 'EDITOR');

    const seedOk = SEED_PATTERN.test(this.customCfg.seed);
    $('custom-seed').value = this.customCfg.seed;
    $('custom-seed').setAttribute('aria-invalid', String(!seedOk));

    const stageSelect = $('custom-stage-select');
    const clearedOrOpen = this.watchSetup ? CAMPAIGN_STAGES : CAMPAIGN_STAGES.filter((s) => this.progress.records[s.id] || isUnlocked(this.progress, s.id));
    const stagePool = clearedOrOpen.length > 0 ? clearedOrOpen : [CAMPAIGN_STAGES[0]];
    stageSelect.innerHTML = stagePool.map((s) => `<option value="${s.id}">${t(s.nameKey)}</option>`).join('');
    if (!stagePool.some((s) => s.id === this.customCfg.stageId)) this.customCfg.stageId = stagePool[0].id;
    stageSelect.value = this.customCfg.stageId;

    const docSelect = $('custom-doctrine');
    docSelect.innerHTML = [
      `<option value="AUTO">${t('custom.doctrine_auto')}</option>`,
      ...Object.values(DOCTRINES).map((d) => `<option value="${d.id}">${t(d.nameKey)}</option>`),
    ].join('');
    docSelect.value = this.customCfg.doctrineId || 'AUTO';

    $('custom-han-gold').value = this.customCfg.playerGold;
    $('custom-han-prov').value = this.customCfg.playerProvisions;
    $('custom-chu-gold').value = this.customCfg.enemyBudget;
    if (this.watchSetup) this.customCfg.aiDiff = 'STANDARD';
    $('custom-ai-diff').value = this.customCfg.aiDiff;
    $('custom-ai-diff').disabled = Boolean(this.watchSetup);

    let mapValid = true;
    if (src === 'EDITOR') {
      this._syncCustomBrushes();
      const chk = validateCustomMap(this.customCfg.grid, this.customCfg.flagPos);
      mapValid = chk.valid;
      $('custom-valid-note').textContent = t(chk.valid ? 'custom.map_ok' : chk.reasonKey);

    }

    for (const [field, input] of Object.entries(this.customOptionInputs)) input.value = String(this.customCfg[field] ?? (field.endsWith('Groups') ? 0 : { preset: 'FORTRESS', weather: 'RANDOM', timeOfDay: 'DAY', objective: 'AUTO', enemyTemper: 'BALANCED' }[field]));
    if (seedOk) {
      try {
        this.customPreview = this.watchSetup ? buildWatchScenario(this.customCfg) : buildCustomScenario(this.customCfg);
        if (!this.watchSetup) {
          const draft = new StarterArmy(this.customPreview.stage);
          draft.recruited = draftArmy(draft.stage.playerGold, draft.stage.playerProvisions, undefined, this.customCfg.armyPreset || 'BALANCED');
          draft._autoDeployHan();
          this.customPreview.hanDeployments = draft.hanDeployments.slice(0, Math.max(0, draft.hanDeployments.length - reservePolicy(this.customPreview.stage).han * 3));
        }
        this.customPreviewRevision = (this.customPreviewRevision || 0) + 1;
        if (this.screen === 'custom') this.board.setStage(this.customPreview.stage, `editor|${this.customPreviewRevision}`, false);
      } catch { mapValid = false; }
    }
    $('btn-custom-launch').disabled = !seedOk || !mapValid;
    this._syncCustomShareCode();
    this.simpleSetup?.sync();
  }

  _paintCustomStroke(a, b) {
    if (!a || !b || this.customCfg.source !== 'EDITOR') return;
    const steps = Math.max(Math.abs(a.col - b.col), Math.abs(a.row - b.row));
    for (let i = 0; i <= steps; i++) {
      const ratio = steps ? i / steps : 0; const col = Math.round(a.col + (b.col - a.col) * ratio); const viewRow = Math.round(a.row + (b.row - a.row) * ratio); const row = this.customCfg.mirror ? GRID_ROWS - 1 - viewRow : viewRow;
      if (col < 0 || col >= GRID_COLS || row < 0 || row >= GRID_ROWS) continue;
      if (this.customBrush.startsWith('AMBUSH:')) {
        this.customCfg.ambushSpots = (this.customCfg.ambushSpots || []).filter((spot) => spot.col !== col || spot.row !== row);
        if (this.customBrush !== 'AMBUSH:ERASE' && this.customCfg.ambushSpots.length < 24) this.customCfg.ambushSpots.push({ kind: this.customBrush.slice(7), col, row });
      } else if (this.customBrush === 'FLAG') this.customCfg.flagPos = { col, row };
      else this.customCfg.grid[row][col] = this.customBrush;
    }
    this._renderCustom();
  }

  _drawCustomEditorCanvas() {
    const canvas = $('custom-editor-canvas');
    const g = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const cw = w / GRID_COLS;
    const ch = h / GRID_ROWS;
    g.clearRect(0, 0, w, h);
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        const t = this.customCfg.grid[r][c];
        g.fillStyle = TERRAIN_CONFIG[t]?.color || '#e5d8bc';
        g.fillRect(c * cw, r * ch, cw, ch);
        g.strokeStyle = 'rgba(20, 17, 16, 0.2)';
        g.lineWidth = 1;
        g.strokeRect(c * cw, r * ch, cw, ch);
      }
    }
    // Han deploy divider
    g.strokeStyle = PALETTE.hanPrimary;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo((HAN_DEPLOY_MAX_COL + 1) * cw, 0);
    g.lineTo((HAN_DEPLOY_MAX_COL + 1) * cw, h);
    g.stroke();

    // Flag marker
    const fc = this.customCfg.flagPos.col;
    const fr = this.customCfg.flagPos.row;
    g.fillStyle = PALETTE.chuPrimary;
    g.beginPath();
    g.arc((fc + 0.5) * cw, (fr + 0.5) * ch, Math.min(cw, ch) * 0.35, 0, Math.PI * 2);
    g.fill();
  }

  _startCustomBattle(overrideSeed = null, edit = false) {
    this.watchMode = false; this.watchOptions = null;
    const seed = overrideSeed || this.customCfg.seed || createSeedCode('CHU');
    this.isCustomMatch = true;
    this.stageId = 'custom';
    this.seed = seed;

    const scenario = buildCustomScenario({ ...this.customCfg, seed });
    this.stage = scenario.stage;
    this.doctrine = scenario.doctrine;
    this.chuPlan = scenario.chuPlan;

    this.scouted = false;
    this.besiegeDays = this.customCfg.besiegeDays || 0;
    this.recruited = this._emptyCounts();
    this.hanDeployments = [];
    this.engine = null;
    this.activeStratagem = null;
    this.lastResult = null;
    this.simAccumulator = 0;
    this.renderAlpha = 1;
    this.fx.reset();
    this.hover = null;
    this.peek = null;
    this.cursor = { col: 3, row: 4 };
    this.returnToPause = false;
    this.lastSeals = null;
    this.unlocks = FULL_UNLOCKS;
    this.formation = null;
    this.armyPreset = this.customCfg.armyPreset || 'BALANCED';
    this._prepareLoadout();
    if (this.customCfg.hanSkills) this.selectedStratagems = new Set(this.customCfg.hanSkills);

    const customTotal = this.customCfg.hanCounts ? Object.values(this.customCfg.hanCounts).reduce((s, n) => s + (n || 0), 0) : 0;
    this.recruited = customTotal > 0 ? { ...this._emptyCounts(), ...this.customCfg.hanCounts } : draftArmy(this.stage.playerGold, this.stage.playerProvisions, this.unlocks.units, this.customCfg.armyPreset || 'BALANCED');
    for (let i = 0; i < reservePolicy(this.stage).han; i++) this._buyReserve();
    if (this.hanReserveRosters.length < reservePolicy(this.stage).han || this._getTotalRecruited() <= this.hanReserveRosters.length * 3) {
      this.show('custom'); $('custom-share-status').textContent = t('custom.reserve_budget'); return;
    }
    this._applyBesiegePreviewToGates();
    this.show('war');
    this.board.setStage(this.stage, `custom|${seed}|${this.customCfg.source}`, false);
    this._autoDeployHan();
    this._setState(GAME_STATES.DEPLOYMENT);
    if (!edit) this._launchBattle();
  }

  _startWatchBattle(seedOverride = null, swap = false) {
    const seed = seedOverride || this.customCfg.seed;
    this.customCfg.seed = seed;
    if (swap) {
      const attacker = this.customCfg.attackerTemper || 'BALANCED'; this.customCfg.attackerTemper = this.customCfg.enemyTemper || 'BALANCED'; this.customCfg.enemyTemper = attacker;
      const budget = this.customCfg.playerGold; this.customCfg.playerGold = this.customCfg.enemyBudget; this.customCfg.enemyBudget = budget;
      for (const field of ['Army', 'Formation', 'Skills', 'Counts']) {
        const value = this.customCfg[`han${field}`]; this.customCfg[`han${field}`] = this.customCfg[`chu${field}`]; this.customCfg[`chu${field}`] = value;
      }
    }
    let scene;
    try { scene = buildWatchScenario(this.customCfg, seed); } catch { this.show('custom'); $('custom-share-status').textContent = t('custom.reserve_budget'); return; }
    this.isCustomMatch = true; this.watchMode = true; this.watchSetup = true; this.stageId = 'watch'; this.seed = seed;
    this.stage = scene.stage; this.doctrine = scene.doctrine; this.chuPlan = scene.chuPlan;
    this.engine = null; this.activeStratagem = null; this.lastResult = null; this.scouted = true; this.besiegeDays = 0; this.unlocks = FULL_UNLOCKS;
    this.hanDeployments = scene.hanDeployments; this.recruited = this._emptyCounts();
    this._prepareLoadout(); this.selectedStratagems = new Set(scene.selectedStratagems); this.hanReserveRosters = scene.hanReserveGroups;
    for (const unit of this.hanDeployments) this.recruited[unit.type]++;
    for (const group of this.hanReserveRosters) for (const type of group.types) this.recruited[type]++;
    this.warPlanDraft = createWarPlan(this.hanDeployments); this.watchOptions = scene;
    this._syncLoadout(); this.show('war'); this.board.setStage(this.stage, `watch|${seed}|${swap}`);
    this._launchBattle();
  }

  _watchUnitVisible(unit) {
    if (!this.watchMode) return unit.faction === FACTIONS.HAN || !unit.concealed;
    if (this.watchShowHan && this.watchShowChu) return true;
    return Boolean(this.watchShowHan && this.engine.ambushSystem.canSee(FACTIONS.HAN, unit) || this.watchShowChu && this.engine.ambushSystem.canSee(FACTIONS.CHU, unit));
  }

  _syncWatchUI() {
    $('watch-controls').classList.toggle('hidden', !this.watchMode);
    $('btn-retreat').classList.toggle('hidden', this.watchMode);
    $('btn-p-retreat').classList.toggle('hidden', this.watchMode);
    $('command-battle').classList.toggle('hidden', this.watchMode);
    $('stratagem-list').classList.remove('hidden');
    $('battle-stratagem-title').classList.toggle('hidden', this.watchMode);
    if (!this.watchMode || !this.engine?.commanders) return;
    for (const faction of [FACTIONS.HAN, FACTIONS.CHU]) {
      const commander = this.engine.commanders[faction];
      const message = `${t(`watch.side.${faction}`)} (${t(`customChoice.${commander.temper}`)}): ${t(`watch.plan.${commander.thought.plan}`)}. ${t(`watch.reason.${commander.thought.reason}`)}`;
      const line = $(faction === FACTIONS.HAN ? 'watch-han-thought' : 'watch-chu-thought'); if (line.textContent !== message) line.textContent = message;
    }
    const log = this.engine.commanders.log.slice(-30).map((entry) => `${(entry.tick / 30).toFixed(1)}s ${t(`watch.side.${entry.faction}`)}: ${t(STRATAGEMS[entry.id].nameKey)}`).join('\n');
    if ($('watch-log').textContent !== log) $('watch-log').textContent = log;
  }

  // War table flow

  _startStage(stageId, seed) {
    this.watchMode = false; this.watchOptions = null;
    this.isCustomMatch = false;
    this.stageId = stageId;
    this.seed = seed;

    const scenario = buildScenario(stageId, seed);
    this.stage = scenario.stage;
    this.doctrine = scenario.doctrine;
    this.chuPlan = scenario.chuPlan;

    this.scouted = false;
    this.besiegeDays = 0;
    this.recruited = this._emptyCounts();
    this.hanDeployments = [];
    this.engine = null;
    this.activeStratagem = null;
    this.lastResult = null;
    this.simAccumulator = 0;
    this.renderAlpha = 1;
    this.fx.reset();
    this.hover = null;
    this.peek = null;
    this.cursor = { col: 3, row: 4 };
    this.returnToPause = false;
    this.lastSeals = null;
    this.unlocks = this.stage.campaign?.unlocks ?? FULL_UNLOCKS;
    this.formation = null;
    this.armyPreset = 'AUTO';
    this._prepareLoadout();

    this._seedDefaultStarterRoster();
    this._applyBesiegePreviewToGates();
    this.show('war');
    this.board.setStage(this.stage, `${stageId}|${seed}`);
    this._setState(GAME_STATES.LOGISTICS);
    this.simpleSetup?.showGuide();
  }

  _useArmyPreset(preset) {
    this.hanReserveRosters = [];
    this.recruited = draftArmy(this.stage.playerGold - (this.scouted ? SIEGE_CONSTANTS.SCOUT_GOLD_COST : 0), this.stage.playerProvisions / (1 + this.besiegeDays * SIEGE_CONSTANTS.PROVISIONS_PER_DAY_RATE), this.unlocks.units, preset);
    this.hanDeployments = [];
    this.armyPreset = preset;
    this._updateLogisticsUI();
    if (this.state === GAME_STATES.DEPLOYMENT) this._autoDeployHan();
  }

  _useFormation(kind) {
    const pitch = 0.83 + [...String(kind)].reduce((n, ch) => n + ch.charCodeAt(0), 0) % 7 * 0.055;
    soundEngine.play('order.formation', { pitch });
    this.formation = kind;
    const reserved = this._reservedTypeCounts();
    const units = UNIT_ORDER.flatMap((type) => Array.from({ length: Math.max(0, this.recruited[type] - reserved[type]) }, () => this._createHanUnit(type, 0, 0)));
    this.hanDeployments = placeFormation(this.stage, units, kind);
    for (const unit of this.hanDeployments) unit.deathGround = isDeathGroundTile(this.stage, unit.col, unit.row);
    this.selectedUnitId = null;
    this._updateDeploymentUI();
  }

  _seedDefaultStarterRoster() {
    const cycle = [
      UNIT_TYPES.INFANTRY,
      UNIT_TYPES.SPEARMEN,
      UNIT_TYPES.ARCHER,
      UNIT_TYPES.HEAVY_SHIELD,
      UNIT_TYPES.CAVALRY,
      UNIT_TYPES.SHOCK_SWORDS,
      UNIT_TYPES.ARCHER,
      UNIT_TYPES.HORSE_ARCHER,
      UNIT_TYPES.ENGINEER,
      UNIT_TYPES.SIEGE_RAM,
      UNIT_TYPES.GREAT_CROSSBOW,
      UNIT_TYPES.GENERAL,
      UNIT_TYPES.TREBUCHET,
      UNIT_TYPES.SIEGE_TOWER,
    ];
    let guard = 0;
    let placedAny = true;
    while (placedAny && guard < 100) {
      placedAny = false;
      guard++;
      for (const type of cycle) {
        if (type === UNIT_TYPES.GENERAL && this.recruited[type] >= 1) continue;
        if (type === UNIT_TYPES.SIEGE_RAM && this.recruited[type] >= 3) continue;
        if (type === UNIT_TYPES.SIEGE_TOWER && this.recruited[type] >= 2) continue;
        if (type === UNIT_TYPES.TREBUCHET && this.recruited[type] >= 2) continue;
        if (type === UNIT_TYPES.GREAT_CROSSBOW && this.recruited[type] >= 2) continue;
        if (type === UNIT_TYPES.ENGINEER && this.recruited[type] >= 3) continue;
        const { goldCost, provisionsCost } = UNIT_STATS[type];
        if (!this.unlocks.units.includes(type) || this._getRemainingGold() < goldCost) continue;
        if (this.stage.campaign && this._getRemainingProvisions() < provisionsCost) continue;
        this.recruited[type]++;
        placedAny = true;
      }
    }
  }

  _prepareLoadout() {
    this.hanReserveRosters = [];
    this.pendingReserve = null;
    this.warPlanDraft = createWarPlan();
    this.selectedColumn = 1;
    this.pendingPlanTarget = null;
    this.pendingCommand = null;
    this.commandSelection = null;
    this.commandPrep.key = this.commandBattle.key = "";
    this.selectedStratagems = new Set(Object.keys(STRATAGEMS).slice(0, 5));
    for (const host of ['loadout-list', 'deploy-loadout-list']) {
    const list = $(host);
    list.replaceChildren();
    for (const def of Object.values(STRATAGEMS)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.loadoutId = def.id;
      btn.addEventListener('click', () => {
        if (this.selectedStratagems.has(def.id)) this.selectedStratagems.delete(def.id);
        else if (this.selectedStratagems.size < 5) this.selectedStratagems.add(def.id);
        this._syncLoadout();
        this._updateLogisticsUI();
        if (this.state === GAME_STATES.DEPLOYMENT) this._updateDeploymentUI();
      });
      list.append(btn);
    }
    }
    this._syncLoadout();
  }

  _syncLoadout() {
    if (!this.selectedStratagems) return;
    $('loadout-count').textContent = t('loadout.choose', { n: this.selectedStratagems.size });
    $('deploy-loadout-count').textContent = $('loadout-count').textContent;
    for (const btn of [...$('loadout-list').children, ...$('deploy-loadout-list').children]) {
      const def = STRATAGEMS[btn.dataset.loadoutId];
      const label = `${t(def.nameKey)}: ${t(`short.${def.id}`)}`;
      if (btn.textContent !== label) btn.textContent = label;
      btn.title = t(`short.${def.id}`);
      btn.setAttribute('aria-pressed', String(this.selectedStratagems.has(def.id)));
      btn.disabled = !this.selectedStratagems.has(def.id) && this.selectedStratagems.size === 5;
    }
    this.battleHud.setAllowed([...this.selectedStratagems]);
    $('reserve-prep').classList.toggle('hidden', !reservePolicy(this.stage).han);
    $('reserve-prep-count').textContent = t('reserve.prep_count', { n: this.hanReserveRosters.length });
    $('weather-forecast').textContent = t('weather.forecast') + ' ' + (this.stage.weatherForecast || []).map((event) => `${t(`weather.${event.kind}`)} ${Math.floor(event.tick / 1800)}:${String((event.tick / 30) % 60).padStart(2, '0')} (${event.col + 1}, ${event.row + 1})`).join('; ');
  }

  _setState(nextState) {
    if (nextState !== GAME_STATES.BATTLE) soundEngine.leaveBattle();
    this.state = nextState;
    document.querySelector('.war-screen')?.setAttribute('data-phase', nextState);
    this.simpleSetup?.resetWar();
    this.selectedUnitId = null;
    this.dragging = null;
    this.linePreviewCells = [];
    this.battleOrderMode = null;
    this.orderGhostSlots = null;
    this.orderDragLine = null;
    this.board.needsLayout = true;

    $('panel-logistics').classList.toggle('hidden', nextState !== GAME_STATES.LOGISTICS);
    $('panel-logistics').classList.remove('more-open');
    $('panel-deployment').classList.toggle('hidden', nextState !== GAME_STATES.DEPLOYMENT);
    $('panel-battle').classList.toggle('hidden', nextState !== GAME_STATES.BATTLE && nextState !== GAME_STATES.RESULT);
    $('btn-jump-fight').classList.toggle('hidden', nextState !== GAME_STATES.BATTLE);
    if (nextState !== GAME_STATES.BATTLE) {
      $('targeting-banner').classList.add('hidden');
      this._hideBanner();
    }

    this._syncHeader();
    this._syncObjectiveBar();
    if (nextState === GAME_STATES.LOGISTICS) this._updateLogisticsUI();
    if (nextState === GAME_STATES.DEPLOYMENT) this._updateDeploymentUI();
    if (nextState === GAME_STATES.BATTLE) this._updateBattleUI();
    this.simpleSetup?.syncBattleBar();
    this._updateInspector();
  }

  _syncHeader() {
    this._syncHints();
    $('phase-badge').textContent = t(`hud.phase.${this.state}`);
    $('seed-value').textContent = this.seed;
    if (this.stage) $('stage-title-bar').textContent = t(this.stage.nameKey);
  }

  _syncHints() {
    const el = $('control-hint');
    if (!el) return;
    const device = this.inputDevice || (coarsePointer() ? 'touch' : 'mouse');
    const phase = this.state === GAME_STATES.DEPLOYMENT ? 'deploy' : this.state === GAME_STATES.BATTLE ? 'battle' : 'prep';
    const message = t(this.state === GAME_STATES.RESULT ? 'hint.result' : `hint.${phase}.${device}`);
    if (el.textContent !== message) el.textContent = message;
  }

  // Logistics calculations

  _getTotalRecruited() {
    return Object.values(this.recruited).reduce((sum, n) => sum + n, 0);
  }

  _getSpentGold() {
    let gold = this.scouted ? SIEGE_CONSTANTS.SCOUT_GOLD_COST : 0;
    for (const type of UNIT_ORDER) gold += this.recruited[type] * UNIT_STATS[type].goldCost;
    return gold;
  }

  _getRemainingGold() {
    return (this.stage ? this.stage.playerGold : 0) - this._getSpentGold();
  }

  _getBaseProvisionsUpkeep() {
    let prov = 0;
    for (const type of UNIT_ORDER) prov += this.recruited[type] * UNIT_STATS[type].provisionsCost;
    return prov;
  }

  _getBesiegeProvisionsCost() {
    if (this.besiegeDays <= 0) return 0;
    return Math.ceil(this._getBaseProvisionsUpkeep() * SIEGE_CONSTANTS.PROVISIONS_PER_DAY_RATE * this.besiegeDays);
  }

  _getRemainingProvisions() {
    return (this.stage ? this.stage.playerProvisions : 0) - this._getBaseProvisionsUpkeep() - this._getBesiegeProvisionsCost();
  }

  _applyBesiegePreviewToGates() {
    if (!this.stage) return;
    const mult = Math.max(0.35, 1 - this.besiegeDays * SIEGE_CONSTANTS.GATE_HP_REDUCTION_PER_DAY);
    for (const g of this.stage.gates) {
      g.hp = Math.round(g.maxHp * mult);
      g.breached = false;
    }
  }

  _buyScouts() {
    if (this.scouted || this._getRemainingGold() < SIEGE_CONSTANTS.SCOUT_GOLD_COST) return;
    this.scouted = true;
    soundEngine.playGong();
    this._updateLogisticsUI();
  }

  _updateLogisticsUI() {
    if (!this.stage) return;
    const remGold = this._getRemainingGold();
    const remProv = this._getRemainingProvisions();
    const totalUnits = this._getTotalRecruited();

    $('logistics-brief').textContent = t(this.stage.briefKey);
    $('res-gold').textContent = remGold;
    $('res-provisions').textContent = remProv;
    $('res-army-count').textContent = totalUnits;
    $('res-prov-pill').classList.toggle('starving', remProv < 0);
    $('starving-warning').classList.toggle('hidden', remProv >= 0);

    $('siege-block').classList.toggle('hidden', !this.unlocks.besiege);
    $('btn-scout').classList.toggle('hidden', !this.unlocks.scouts);
    $('scout-intel-text').textContent = this._formatScoutReport();
    const scoutBtn = $('btn-scout');
    scoutBtn.textContent = this.scouted
      ? t('logistics.scout_done')
      : t('logistics.scout_btn', { cost: SIEGE_CONSTANTS.SCOUT_GOLD_COST });
    scoutBtn.disabled = this.scouted || remGold < SIEGE_CONSTANTS.SCOUT_GOLD_COST;

    for (const type of UNIT_ORDER) {
      const row = this.recruitRows[type];
      const available = this.unlocks.units.includes(type);
      row.root.classList.toggle('hidden', !available);
      this.reserveChips[type].button.classList.toggle('hidden', !available);
      row.count.textContent = this.recruited[type];
      row.minus.disabled = this.recruited[type] <= this._reservedTypeCounts()[type];
      row.plus.disabled = remGold < UNIT_STATS[type].goldCost;
    }

    $('besiege-days-label').textContent = `${this.besiegeDays} ${t('hud.day_unit')}`;
    document.querySelectorAll('.day-btn').forEach((btn) => btn.classList.toggle('active', Number(btn.dataset.days) === this.besiegeDays));
    $('besiege-effect-text').textContent = t('logistics.besiege_effect', {
      gatePct: Math.round(this.besiegeDays * SIEGE_CONSTANTS.GATE_HP_REDUCTION_PER_DAY * 100),
      moraleLoss: this.besiegeDays * SIEGE_CONSTANTS.ENEMY_MORALE_REDUCTION_PER_DAY,
      cost: this._getBesiegeProvisionsCost(),
    });

    this._syncLoadout();
    $('btn-to-deploy').disabled = totalUnits === 0 || this.selectedStratagems?.size !== 5;
    $('need-unit-note').classList.toggle('hidden', totalUnits > 0);
    this.simpleSetup?.syncWarLogistics();
  }

  // Deployment

  _getDeployedCounts() {
    const counts = this._emptyCounts();
    for (const d of this.hanDeployments) counts[d.type]++;
    return counts;
  }

  _reconcileDeploymentsWithRoster() {
    const kept = [];
    const seen = this._emptyCounts();
    for (const d of this.hanDeployments) {
      if (seen[d.type] < this.recruited[d.type] - this._reservedTypeCounts()[d.type]) {
        kept.push(d);
        seen[d.type]++;
      }
    }
    this.hanDeployments = kept;

    const remaining = this._getReserveCounts();
    const firstAvail = UNIT_ORDER.find((type) => remaining[type] > 0);
    if (firstAvail) this.selectedReserveType = firstAvail;
  }

  _getReserveCounts() {
    const deployed = this._getDeployedCounts();
    const res = this._emptyCounts();
    const held = this._reservedTypeCounts();
    for (const type of UNIT_ORDER) res[type] = Math.max(0, this.recruited[type] - deployed[type] - held[type]);
    return res;
  }

  _reservedTypeCounts() {
    const counts = this._emptyCounts();
    for (const group of this.hanReserveRosters || []) for (const type of group.types) counts[type]++;
    return counts;
  }

  _buyReserve() {
    if (!reservePolicy(this.stage).han || this.hanReserveRosters.length >= reservePolicy(this.stage).han) return false;
    const held = this._reservedTypeCounts(); const chosen = [];
    const available = { ...this.recruited };
    for (const type of UNIT_ORDER) available[type] -= held[type];
    for (const type of ['INFANTRY', 'ARCHER', 'CAVALRY', ...UNIT_ORDER]) {
      if (chosen.length >= 3) break;
      if (available[type] > 0) { chosen.push(type); available[type]--; }
    }
    if (chosen.length < 3) return false;
    this.hanReserveRosters.push({ types: chosen });
    for (const type of chosen) { const at = this.hanDeployments.findIndex((u) => u.type === type); if (at >= 0) this.hanDeployments.splice(at, 1); }
    this._updateLogisticsUI(); return true;
  }

  _isValidHanDeployTile(col, row, ignoreUnitId = null) {
    if (col < 0 || col > HAN_DEPLOY_MAX_COL || row < 0 || row >= GRID_ROWS) return false;
    const terrain = this.stage.grid[row][col];
    if (terrain === TERRAIN.RIVER || terrain === TERRAIN.WALL || terrain === TERRAIN.GATE || terrain === TERRAIN.MOAT) return false;
    return !this.hanDeployments.some((u) => u.id !== ignoreUnitId && u.col === col && u.row === row);
  }

  _createHanUnit(type, col, row) {
    return {
      id: `han_${this.nextHanId++}`,
      faction: FACTIONS.HAN,
      type,
      col,
      row,
      x: col + 0.5,
      y: row + 0.5,
      facing: 0,
      deathGround: isDeathGroundTile(this.stage, col, row),
    };
  }

  _placeReserveAt(col, row) {
    if (!this._isValidHanDeployTile(col, row)) { soundEngine.play('order.invalid'); return false; }
    const reserves = this._getReserveCounts();
    let type = this.selectedReserveType;
    if (!type || reserves[type] <= 0) type = UNIT_ORDER.find((uType) => reserves[uType] > 0);
    if (!type) return false;

    const unit = this._createHanUnit(type, col, row);
    this.hanDeployments.push(unit);
    soundEngine.play('order.deploy.place');
    if (unit.deathGround) this.fx.spawnCallout('callout.death_ground', unit.x, unit.y - 0.35, PALETTE.deathGroundGlow);
    if (reserves[type] === 1) {
      this.selectedReserveType = UNIT_ORDER.find((uType) => uType !== type && reserves[uType] > 0) || type;
    }
    this._updateDeploymentUI();
    return true;
  }

  _removeDeploymentAt(col, row) {
    const idx = this.hanDeployments.findIndex((u) => u.col === col && u.row === row);
    if (idx === -1) return false;
    const removed = this.hanDeployments.splice(idx, 1)[0];
    this.selectedReserveType = removed.type;
    this.selectedUnitId = null;
    soundEngine.play('order.deploy.remove');
    this._updateDeploymentUI();
    return true;
  }

  _placeGroupAt(col, row, count = 5) {
    const offsets = [0, -1, 1, -2, 2, -3, 3];
    let placed = 0;
    for (const dr of offsets) {
      if (placed >= count) break;
      if (this._placeReserveAt(col, row + dr)) placed++;
    }
    if (placed < count) {
      for (const dc of [-1, 1]) {
        for (const dr of offsets) {
          if (placed >= count) break;
          if (this._placeReserveAt(col + dc, row + dr)) placed++;
        }
      }
    }
    return placed > 0;
  }

  _traceLineCells(a, b) {
    if (!a || !b) return [];
    const cells = [];
    const steps = Math.max(Math.abs(b.col - a.col), Math.abs(b.row - a.row));
    const seen = new Set();
    for (let i = 0; i <= steps; i++) {
      const s = steps === 0 ? 0 : i / steps;
      const col = Math.round(a.col + (b.col - a.col) * s);
      const row = Math.round(a.row + (b.row - a.row) * s);
      const key = `${col},${row}`;
      if (!seen.has(key) && this._isValidHanDeployTile(col, row)) {
        seen.add(key);
        cells.push({ col, row });
      }
    }
    return cells;
  }

  _updateLinePreview(a, b) {
    this.linePreviewCells = this._traceLineCells(a, b);
  }

  _commitLinePaint(a, b) {
    const cells = this._traceLineCells(a, b);
    this.linePreviewCells = [];
    for (const c of cells) {
      if (!this._placeReserveAt(c.col, c.row)) break;
    }
    this._updateDeploymentUI();
  }

  _saveFormation(slot) {
    if (this.hanDeployments.length === 0) return;
    let store = {};
    try {
      store = JSON.parse(localStorage.getItem(FORMATIONS_KEY)) || {};
    } catch {
      store = {};
    }
    store[slot] = this.hanDeployments.map((u) => ({ type: u.type, col: u.col, row: u.row }));
    try {
      localStorage.setItem(FORMATIONS_KEY, JSON.stringify(store));
    } catch {
      // Storage unavailable
    }
    this.fx.spawnCallout('deploy.preset_saved', 4.5, 2.0, PALETTE.hanAccent, { slot });
  }

  _loadFormation(slot) {
    let store = {};
    try {
      store = JSON.parse(localStorage.getItem(FORMATIONS_KEY)) || {};
    } catch {
      store = {};
    }
    const saved = store[slot];
    if (!Array.isArray(saved) || saved.length === 0) return;
    this.hanDeployments = [];
    this.selectedUnitId = null;
    const reserves = this._getReserveCounts();
    for (const item of saved) {
      if (reserves[item.type] > 0 && this._isValidHanDeployTile(item.col, item.row)) {
        this.hanDeployments.push(this._createHanUnit(item.type, item.col, item.row));
        reserves[item.type]--;
      }
    }
    soundEngine.playTokenPlace();
    this._updateDeploymentUI();
  }

  _jumpToFighting() {
    if (!this.engine) return;
    const han = this.engine.units.filter((u) => u.alive && !u.routed && u.faction === FACTIONS.HAN);
    const chu = this.engine.units.filter((u) => u.alive && !u.routed && u.faction === FACTIONS.CHU);
    if (han.length === 0 || chu.length === 0) return;
    let bestX = GRID_COLS / 2;
    let bestY = GRID_ROWS / 2;
    let bestDist = Infinity;
    for (const h of han) {
      for (const c of chu) {
        const d = Math.hypot(h.x - c.x, h.y - c.y);
        if (d < bestDist) {
          bestDist = d;
          bestX = (h.x + c.x) * 0.5;
          bestY = (h.y + c.y) * 0.5;
        }
      }
    }
    this.board.centerOn(bestX, bestY, Math.max(this.board.zoom, 1.75));
  }

  _autoDeployHan() {
    if (this.formation) return this._useFormation(this.formation);
    this.hanDeployments = [];
    this.selectedUnitId = null;
    const queue = [];
    for (const type of UNIT_ORDER) {
      for (let i = 0; i < this.recruited[type] - this._reservedTypeCounts()[type]; i++) queue.push(type);
    }

    const midRow = (GRID_ROWS - 1) / 2;
    const gateRows = this.stage.gates.length ? this.stage.gates.map((g) => g.row) : [Math.round(midRow)];

    for (const type of queue) {
      let best = null;
      let bestScore = -Infinity;
      const stats = UNIT_STATS[type];
      for (let r = 0; r < GRID_ROWS; r++) {
        for (let c = 0; c <= HAN_DEPLOY_MAX_COL; c++) {
          if (!this._isValidHanDeployTile(c, r)) continue;
          const terrain = this.stage.grid[r][c];
          const dg = isDeathGroundTile(this.stage, c, r);
          const nearGateRow = Math.min(...gateRows.map((gr) => Math.abs(r - gr)));
          let score = 0;

          if (type === UNIT_TYPES.TREBUCHET || type === UNIT_TYPES.GREAT_CROSSBOW) {
            score += (terrain === TERRAIN.HILL ? 4.2 : 0) + (HAN_DEPLOY_MAX_COL - c) * 1.35 - Math.abs(r - midRow) * 0.15;
          } else if (type === UNIT_TYPES.ARCHER) {
            score += (terrain === TERRAIN.HILL ? 5.5 : 0) + (HAN_DEPLOY_MAX_COL - c) * 0.65 - Math.abs(r - midRow) * 0.12;
          } else if (type === UNIT_TYPES.GENERAL) {
            score += Math.max(0, 4 - Math.abs(c - Math.floor(HAN_DEPLOY_MAX_COL * 0.55))) - Math.abs(r - midRow) * 0.25;
          } else if (stats.isMounted) {
            const flank = r <= 2 || r >= GRID_ROWS - 3 ? 4.0 : 0;
            score += flank + (terrain === TERRAIN.FOREST ? 1.8 : 0) + c * 0.55;
          } else if (type === UNIT_TYPES.SIEGE_RAM || type === UNIT_TYPES.SIEGE_TOWER || type === UNIT_TYPES.ENGINEER) {
            score += c * 1.65 - nearGateRow * 1.1;
          } else {
            score += c * 1.4 - nearGateRow * 0.35 + (dg ? 3.2 : 0);
          }

          if (score > bestScore) {
            bestScore = score;
            best = { col: c, row: r };
          }
        }
      }
      if (best) this.hanDeployments.push(this._createHanUnit(type, best.col, best.row));
    }
    this._updateDeploymentUI();
  }

  _formatScoutReport() {
    if (!this.chuPlan) return '';
    const base = t(this.chuPlan.scoutHintKey);
    const pool = this.scouted
      ? this.chuPlan.placements
      : this.chuPlan.placements.filter((p) => !p.concealedInPrep);
    const list = pool.length > 0 ? pool : this.chuPlan.placements;
    const counts = new Map();
    for (const p of list) counts.set(p.type, (counts.get(p.type) || 0) + 1);
    const topTypes = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([type]) => type);
    if (topTypes.length === 0) return base;
    const counterSet = new Set();
    for (const et of topTypes) {
      for (const ct of UNIT_COUNTERS[et]?.fears || []) {
        if (UNIT_STATS[ct]) counterSet.add(ct);
      }
    }
    const seen = topTypes.map((type) => t(UNIT_STATS[type].nameKey)).join(', ');
    const counters = [...counterSet].slice(0, 3).map((type) => t(UNIT_STATS[type].nameKey)).join(', ');
    return `${base} ${t('deploy.scout_counters', { seen, counters })}`;
  }

  _updateDeploymentUI() {
    if (!this.stage) return;
    this._syncDraftColumns(); this.commandPrep.sync(); this._syncLoadout();
    $('deploy-scout-text').textContent = this._formatScoutReport();

    const reserves = this._getReserveCounts();
    let totalLeft = 0;
    for (const type of UNIT_ORDER) {
      const left = reserves[type];
      totalLeft += left;
      const chip = this.reserveChips[type];
      chip.count.textContent = `×${left}`;
      chip.button.disabled = left <= 0;
      chip.button.classList.toggle('on', this.selectedReserveType === type && left > 0);
    }

    const placed = this.hanDeployments.length;
    $('all-deployed').classList.toggle('hidden', totalLeft > 0 || placed === 0);
    $('btn-clear-deploy').disabled = placed === 0;
    $('btn-take-back').classList.toggle('hidden', !this.selectedUnitId);
    $('btn-start-battle').disabled = placed === 0 || this.selectedStratagems.size !== 5;
    $('need-deploy-note').classList.toggle('hidden', placed > 0);
  }

  // Battle

  _issueSelectedOrder(order) {
    if (!this.engine || this.engine.finished || this.replayMode || this.watchMode || this.selectedBattleIds.size === 0) return;
    if (this.engine.issueOrder([...this.selectedBattleIds], order)) {
      const cue = order.width ? 'order.formation' : ['MOVE','FALL_BACK'].includes(order.kind) ? 'order.move' : order.kind === 'HOLD' ? 'order.stance' : 'order.attack';
      soundEngine.play(cue, { intensity: Math.min(1, 0.35 + this.selectedBattleIds.size / 30) });
      this._updateBattleUI();
    } else soundEngine.play('order.invalid');
  }

  _launchBattle(replayInputs = null) {
    this.fx.reset();
    this.battlePaused = false;
    this.battleSpeed = 1;
    this.activeStratagem = null;
    this.selectedUnitId = null;
    this.selectedBattleIds.clear();
    this.replayMode = Boolean(replayInputs);
    this.simAccumulator = 0;
    this.renderAlpha = 1;

    const starving = this._getRemainingProvisions() < 0;

    this.engine = createEngine({
      stage: this.stage,
      hanDeployments: this.hanDeployments,
      chuDeployments: this.chuPlan.placements,
      doctrine: this.doctrine,
      besiegeDays: this.besiegeDays,
      starving,
      seed: this.seed,
      scheduledInputs: replayInputs,
        selectedStratagems: [...this.selectedStratagems],
        hanReserveGroups: this.hanReserveRosters,
        warPlans: [this.warPlanDraft],
        watchMode: Boolean(this.watchMode),
        watchCommanders: this.watchMode ? this.watchOptions.watchCommanders : null,
        enemySelectedStratagems: this.watchMode ? this.watchOptions.enemySelectedStratagems : undefined,
      listeners: {
        arrow: ({ fromX, fromY, toX, toY, faction }) => {
          this.fx.spawnArrow(fromX, fromY, toX, toY, faction);
          soundEngine.playArrow({ x: fromX, y: fromY, intensity: 0.5, distance: Math.min(1, Math.hypot(toX-fromX,toY-fromY)/12) });
        },
        hit: ({ attacker, defender, isRanged, isCounter }) => {
          const color = defender.faction === FACTIONS.CHU ? PALETTE.chuPrimary : PALETTE.hanPrimary;
          this.fx.spawnInkSplatter(defender.x, defender.y, color, isRanged ? 5 : 8);
          if (isCounter) this.fx.spawnCounterMark(defender.x, defender.y);
          else if (!isRanged && attacker && !this.board.calm && this.settings.quality !== 'low') {
            const heavy = attacker.type === UNIT_TYPES.CAVALRY || attacker.type === UNIT_TYPES.SHOCK_SWORDS || attacker.type === UNIT_TYPES.GENERAL;
            this.fx.spawnSlash(defender.x, defender.y, Math.atan2(defender.y - attacker.y, defender.x - attacker.x), heavy);
            if (attacker.type === UNIT_TYPES.CAVALRY) this.fx.spawnSmoke(defender.x, defender.y, 2, false);
          }
          const type = attacker?.type;
          const targetType = defender.type;
          const cue = isRanged ? (targetType === UNIT_TYPES.HEAVY_SHIELD ? 'battle.arrow.hit.shield' : !targetType || targetType === UNIT_TYPES.SIEGE_TOWER || targetType === UNIT_TYPES.SIEGE_RAM ? 'battle.arrow.hit.wood' : 'battle.arrow.hit.flesh') :
            isCounter && (type === UNIT_TYPES.SPEARMEN || targetType === UNIT_TYPES.SPEARMEN) ? 'battle.melee.brace' : type === UNIT_TYPES.SPEARMEN ? 'battle.melee.spear' : type === UNIT_TYPES.CAVALRY ? 'battle.melee.charge' : type === UNIT_TYPES.SHOCK_SWORDS ? 'battle.melee.flurry' : targetType === UNIT_TYPES.HEAVY_SHIELD ? 'battle.melee.shield' : 'battle.melee.sword';
          soundEngine.play(cue, {x:defender.x,y:defender.y});
        },
        gateHit: ({ gate }) => {
          this.fx.spawnSmoke(gate.col + 0.5, gate.row + 0.5, 4, true);
          soundEngine.play('siege.ram.gate',{x:gate.col+.5,y:gate.row+.5});
        },
        gateBreach: ({ gate }) => {
          this.fx.triggerShake(8, 0.42);
          this.fx.spawnSmoke(gate.col + 0.5, gate.row + 0.5, 16, true);
          this.fx.spawnInkSplatter(gate.col + 0.5, gate.row + 0.5, '#3b2416', 14);
          soundEngine.playGateBreach({x:gate.col+.5,y:gate.row+.5});
        },
        rout: ({ unit }) => {
          if (unit) this.fx.spawnScar(unit.x, unit.y, 'fallen', unit.faction === FACTIONS.CHU ? PALETTE.chuPrimary : PALETTE.hanPrimary, 0.26);
          soundEngine.play('battle.rout',unit || {});
        },
        death: ({ unit }) => {
          if (unit) {
            const color = unit.faction === FACTIONS.CHU ? PALETTE.chuPrimary : PALETTE.hanPrimary;
            this.fx.spawnScar(unit.x, unit.y, 'fallen', color, 0.28);
            this.fx.spawnInkSplatter(unit.x, unit.y, color, 14);
            this.fx.spawnImpactRing(unit.x, unit.y, unit.type === UNIT_TYPES.GENERAL ? 1.5 : 0.75, color);
          }
          soundEngine.play(unit?.type === UNIT_TYPES.GENERAL ? 'battle.commander.fall' : 'battle.death',unit || {});
        },
        rally: ({ unit }) => soundEngine.play('battle.rally',unit || {}),
        callout: ({ key, x, y, color }) => {
          this.fx.spawnCallout(key, x, y, color);
          soundEngine.play('battle.callout',{x,y,intensity:.3});
        },
        banner: ({ key, faction, kind }) => {
          this._showBanner(key, faction);
          if (kind === 'RESERVE') soundEngine.playHorn();
        },
        weatherWarning: ({ kind, col, row }) => {
          const pitch = {RAIN:1.15,FLOOD:.8,ROCKSLIDE:.9,FOREST_FIRE:1.05,MUD:.95}[kind] || 1;
          soundEngine.play('battle.weather.warning',{x:col+.5,y:row+.5,pitch});
          this._showBanner(`weather.warning.${kind}`);
          this.fx.spawnCallout(`weather.${kind}`, col + 0.5, row + 0.5, GOLD);
        },
        weatherStart: ({ kind, col, row }) => {
          this.board.cacheState = '';
          const cue = {RAIN:'battle.weather.rain', FLOOD:'siege.flood', ROCKSLIDE:'battle.weather.rockslide', FOREST_FIRE:'battle.weather.fire', MUD:'battle.weather.mud'}[kind];
          soundEngine.play(cue,{x:col+.5,y:row+.5});
          if (kind === 'RAIN') soundEngine.play('battle.weather.thunder',{x:col+.5,y:row+.5,intensity:.55});
        },
        reserveWarning: ({ faction, col, row }) => {
          this._showBanner(faction === FACTIONS.HAN ? 'reserve.warning.han' : 'reserve.warning.chu');
          this.fx.spawnCallout('callout.reinforce', col + 0.5, row + 0.5, faction === FACTIONS.HAN ? HAN : CHU);
          this.audioReservePosition = {x:col+.5,y:row+.5};
          soundEngine.play('battle.reserve.warning',this.audioReservePosition);
        },
        phaseChange: ({ phase }) => {
          soundEngine.playPhaseTransition(phase);
        },
        stratagem: ({ id, x, y }) => {
          if (id === 'DECOY') this.fx.spawnSmoke(x, y, 14, false);
          soundEngine.playStratagem(id,{x,y});
        },
        flood: ({ tiles }) => {
          for (const { col, row } of tiles) this.fx.spawnSmoke(col + 0.5, row + 0.5, 3, false);
          this.fx.triggerShake(9, 0.5);
          soundEngine.play('siege.flood',{x:tiles[0]?.col+.5,y:tiles[0]?.row+.5});
        },
        floodReceded: ({ tiles }) => {
          this.board.cacheState = '';
          soundEngine.play('siege.flood.recede', { x: tiles[0]?.col + 0.5, y: tiles[0]?.row + 0.5 });
        },
        stoneLaunch: ({fromX,fromY}) => {
          soundEngine.playArtilleryLaunch({x:fromX,y:fromY});
        },
        greatBolt: ({ fromX, fromY, toX, toY, faction }) => {
          this.fx.spawnGreatBolt(fromX, fromY, toX, toY, faction);
          soundEngine.play('siege.greatbolt',{x:fromX,y:fromY});
        },
        artilleryImpact: ({ x, y, radius }) => {
          this.fx.triggerShake(4.8, 0.28);
          this.fx.spawnSmoke(x, y, 12, true);
          this.fx.spawnInkSplatter(x, y, '#4a3f37', 12);
          this.fx.spawnScar(x, y, 'crater', '#2e2620', 0.42);
          this.fx.spawnImpactRing(x, y, radius || 1.2, PALETTE.chuAccent);
          soundEngine.playArtilleryImpact({x,y});
        },
        wallHit: ({wall}) => soundEngine.play('siege.wall.hit',{x:wall.col+.5,y:wall.row+.5}),
        wallCollapse: ({ col, row }) => {
          this.fx.triggerShake(9.5, 0.48);
          this.fx.spawnSmoke(col + 0.5, row + 0.5, 18, false);
          this.fx.spawnInkSplatter(col + 0.5, row + 0.5, '#6b6055', 16);
          this.fx.spawnScar(col + 0.5, row + 0.5, 'crater', '#453d36', 0.48);
          soundEngine.play('siege.wall.collapse',{x:col+.5,y:row+.5});
        },
        wallDefenseDrop: ({ x, y }) => {
          this.fx.spawnSmoke(x, y, 8, true);
          this.fx.spawnImpactRing(x, y, 0.9, '#d96b27');
          soundEngine.play('siege.wall.defense',{x,y});
        },
        ladderPlanted: ({ ladder }) => {
          this.fx.spawnSmoke(ladder.col + 0.5, ladder.row + 0.5, 4, false);
          soundEngine.play('siege.ladder.plant',{x:ladder.col+.5,y:ladder.row+.5});
        },
        ladderPushed: ({ladder}) => soundEngine.play('siege.ladder.push',{x:ladder.col+.5,y:ladder.row+.5}),
        moatBridged: ({col,row}) => soundEngine.play('siege.moat.bridge',{x:col+.5,y:row+.5}),
        towerDocked: ({ col, row }) => {
          this.fx.triggerShake(4, 0.22);
          this.fx.spawnSmoke(col + 0.5, row + 0.5, 6, false);
          soundEngine.play('siege.tower.dock',{x:col+.5,y:row+.5});
        },
        battleEnd: (summary) => {
          this.lastResult = summary;
          if (!this.replayMode) {
            this.lastReplayInputs = summary.stratagemInputs || [];
            this._judgeCampaign(summary);
          }
          this.activeStratagem = null;
          this._updateBattleUI();
          this.state = GAME_STATES.RESULT;
          this._syncHeader();
          $('targeting-banner').classList.add('hidden');
          soundEngine.endBattle();
          setTimeout(() => {
            if (this.lastResult !== summary) return;
            if (this.pauseDialog.open) this.pauseDialog.close();
            if (this.confirmDialog.open) this._answerConfirm(false);
            this._renderResult(summary);
            this.show('result');
          }, RESULT_DELAY_MS);
        },
      },
    });

    this.show('war');
    soundEngine.setSeed(this.seed);
    soundEngine.startBattle(this.engine.phase);
    this.board.stage = this.engine.stage;
    this.board.cacheState = '';
    this._setState(GAME_STATES.BATTLE);
    this.boardStage.focus({ preventScroll: true });
  }

  // Seals and unlocks are decided the moment the battle ends, so leaving early keeps them.
  _judgeCampaign(summary) {
    this.lastSeals = null;
    if (this.isCustomMatch || this.watchMode || !this.stage.campaign) return;
    this.lastSeals = judgeSeals(this.stage, {
      engine: this.engine,
      summary,
      scouted: this.scouted,
      provisionsLeft: this._getRemainingProvisions(),
    });
    if (summary.winner === FACTIONS.HAN) {
      const firstWin = !this.progress.records[this.stage.id]?.cleared;
      recordVictory(this.progress, this.stage, summary, this.lastSeals);
      if (firstWin) soundEngine.play('ui.campaign.unlock');
    }
  }

  _onStratagemClick(id) {
    if (!this.engine || this.engine.finished || this.replayMode || this.watchMode || !this.engine.stratagems.canUse(id, this.engine)) return;
    const def = STRATAGEMS[id];
    if (!def) return;

    if (!def.requiresTarget) {
      this.engine.activateStratagem(def.id, null);
      this.activeStratagem = null;
    } else {
      this.activeStratagem = this.activeStratagem === def.id ? null : def.id;
    }
    this._updateBattleUI();
  }

  _updateBattleUI() {
    if (!this.engine) return;
    const status = this.engine.reserves?.status() || { han: 0, chu: 0 };
    this.commandBattle.sync();
    this._syncWatchUI();
    $('reserve-status').textContent = t('reserve.status', status);
    for (const button of $('reserve-call-buttons').children) {
      const group = this.engine.reserves?.han.find((g) => g.id === Number(button.dataset.reserveGroup));
      button.textContent = t('reserve.call', { n: Number(button.dataset.reserveGroup) + 1 });
      button.hidden = !group;
      button.disabled = !group || group.called || this.replayMode || this.watchMode || this.engine.finished;
    }
    for (const id of [...this.selectedBattleIds]) {
      const u = this.engine.units.find((unit) => unit.id === id);
      if (!u || !u.alive || u.fled) this.selectedBattleIds.delete(id);
    }
    const selN = this.selectedBattleIds.size;
    $('replay-pill').classList.toggle('hidden', !this.replayMode);
    $('order-bar').classList.toggle('hidden', this.replayMode || this.watchMode || selN === 0);
    $('momentum-box').classList.add('hidden');
    $('order-sel-count').textContent = selN > 0 ? t('battle.selected_count', { n: selN }) : '';
    const hasSel = selN > 0 && !this.engine.finished;
    $('btn-order-advance').disabled = !hasSel;
    $('btn-order-hold').disabled = !hasSel;
    $('btn-order-retreat').disabled = !hasSel;
    $('btn-order-clear').disabled = !hasSel;

    this.battleHud.sync({
      engine: this.engine,
      battlePaused: this.battlePaused,
      battleSpeed: this.battleSpeed,
      activeStratagem: this.activeStratagem,
    });
    const dam = !this.replayMode && !this.watchMode && this.engine.sluice?.mode === 'PLAYER_DAM';
    $('btn-dam').classList.toggle('hidden', !dam);
    if (dam) {
      $('btn-dam').disabled = !this.engine.damReady;
      const sluice = this.engine.sluice;
      const floodLeft = sluice.flooded && sluice.recedeTick !== undefined ? Math.ceil((sluice.recedeTick - this.engine.tick) / SIM_TICK_RATE) : 0;
      $('btn-dam').textContent = floodLeft > 0 ? t('battle.sluice_flooding', { sec: floodLeft }) : t(sluice.released ? 'battle.sluice_done' : 'battle.sluice_btn');
    }
    this._syncObjectiveBar();
    this.simpleSetup?.syncBattleBar();
  }

  _syncObjectiveBar() {
    const bar = $('objective-bar');
    if (!bar) return;
    if (!this.stage || (this.state !== GAME_STATES.LOGISTICS && this.state !== GAME_STATES.DEPLOYMENT && this.state !== GAME_STATES.BATTLE)) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    const obj = this.engine?.objective || this.stage.campaign?.objective || this.stage.objective || { type: 'TAKE_TENT' };
    const objType = obj.type || 'TAKE_TENT';
    $('obj-title').textContent = `${t('objective.label')}: ${t(`objective.${objType}.title`)}`;

    if (this.state === GAME_STATES.BATTLE && this.engine) {
      const st = this.engine.getObjectiveStatus();
      const phaseTag = this.engine.phase ? ` · ${t(`phase.${this.engine.phase}`)}` : '';
      $('obj-title').textContent = `${t('objective.label')}: ${t(`objective.${objType}.title`)}${phaseTag}`;
      $('obj-progress').textContent = t(`objective.${st.type}.progress`, st.progressParams);
      const sec = Math.ceil(st.timeLeftSec);
      const mm = Math.floor(sec / 60);
      const ss = String(sec % 60).padStart(2, '0');
      $('obj-timer').textContent = `${mm}:${ss}`;
    } else {
      $('obj-progress').textContent = t(`objective.${objType}.desc`);
      const totalSec = objType === 'SURVIVE_RELIEF' ? Math.min(obj.surviveSeconds || 210, battleTimeLimit(this.stage) / SIM_TICK_RATE) : Math.round(battleTimeLimit(this.stage) / SIM_TICK_RATE);
      const mm = Math.floor(totalSec / 60);
      const ss = String(totalSec % 60).padStart(2, '0');
      $('obj-timer').textContent = `${mm}:${ss}`;
    }
  }

  _computeRankKey(summary) {
    if (summary.winner !== FACTIONS.HAN) return 'result.rank.defeated';
    const survivalRatio = summary.hanSurvivors / Math.max(1, summary.hanTotal);
    const goldRatio = this._getRemainingGold() / Math.max(1, this.stage.playerGold);
    const provOk = this._getRemainingProvisions() >= 0;
    if (survivalRatio >= 0.65 && (goldRatio >= 0.08 || provOk)) return 'result.rank.god_of_war';
    if (survivalRatio >= 0.35) return 'result.rank.grand_general';
    return 'result.rank.strategist';
  }

  _renderResult(summary, { replayIntro = true } = {}) {
    const isWin = summary.winner === FACTIONS.HAN;
    const banner = $('result-banner');
    banner.className = `result-banner ${isWin ? 'victory' : 'defeat'}`;
    banner.textContent = t(isWin ? 'result.victory' : 'result.defeat');

    const reasonKey = `result.reason.${summary.victoryReason || (isWin ? 'ROUT' : 'DEFEAT')}`;
    $('result-reason').textContent = t(reasonKey);
    this._renderCampaignResult(isWin);
    const watchSummary = $('watch-result-summary'); watchSummary.classList.toggle('hidden', !this.watchMode); watchSummary.replaceChildren();
    if (this.watchMode) {
      banner.textContent = t('watch.finished');
      for (const faction of [FACTIONS.HAN, FACTIONS.CHU]) {
        const commander = this.engine.commanders[faction]; const recent = commander.history.slice(-3); if (!recent.length) recent.push(commander.thought);
        const paragraph = document.createElement('p'); paragraph.textContent = t(`watch.side.${faction}`) + ': ' + recent.map((entry) => t(`watch.plan.${entry.plan}`) + ', ' + t(`watch.reason.${entry.reason}`)).join('; '); watchSummary.append(paragraph);
      }
      const decided = document.createElement('p'); decided.textContent = t('watch.decided', { side: t(`watch.side.${summary.winner}`), reason: t(`result.reason.${summary.victoryReason}`) }); watchSummary.append(decided);
    }
    $('btn-watch-replay').classList.toggle('hidden', !this.lastReplayInputs);
    $('result-rank').textContent = t(this._computeRankKey(summary));

    const doc = DOCTRINES[summary.doctrineId] || this.doctrine;
    $('result-doctrine-name').textContent = t(doc.nameKey);
    $('result-doctrine-desc').textContent = t(doc.descKey);

    const rows = [
      [t('hud.seed'), this.seed],
      [t('result.stat.duration'), formatDuration(summary.elapsed, i18n.getLang())],
      [t('result.stat.gold_eff'), `${this._getRemainingGold()} / ${this.stage.playerGold}`],
      [t('result.stat.prov_eff'), `${this._getRemainingProvisions()}`],
      [t('result.stat.han_loss'), `${summary.hanCasualties} / ${summary.hanTotal}`],
      [t('result.stat.chu_loss'), `${summary.chuDefeated} / ${summary.chuTotal}`],
    ];
    $('result-stats').innerHTML = rows.map(([k, v]) => `<div class="stat-tile"><span>${k}</span><strong>${v}</strong></div>`).join('');
    const story = this.isCustomMatch ? null : this.stage.campaign;
    const hasNextStage = Boolean(story && isWin && CAMPAIGN_STAGES[stageIndex(this.stage.id) + 1]);
    this.resultScene.present({
      summary,
      isWin,
      watchMode: this.watchMode,
      provisionsLeft: this._getRemainingProvisions(),
      hasNextStage,
      replayIntro,
    });
  }

  _renderCampaignResult(isWin) {
    const story = this.isCustomMatch ? null : this.stage.campaign;
    const line = $('result-line');
    const list = $('result-seals');
    const next = story ? CAMPAIGN_STAGES[stageIndex(this.stage.id) + 1] : null;
    line.classList.toggle('hidden', !story);
    list.classList.toggle('hidden', !story || !isWin);
    $('btn-next-stage').classList.toggle('hidden', !story || !isWin || !next);
    if (!story) return;
    line.textContent = t(isWin ? story.winKey : story.lossKey);
    const goals = ['seal.1.desc', 'seal.2.desc', story.seal3.descKey];
    list.innerHTML = goals
      .map((key, i) => {
        const on = this.lastSeals?.[i];
        return `<li class="${on ? 'on' : ''}"><svg class="seal-pip${on ? ' on' : ''}" viewBox="0 0 32 32" aria-hidden="true"><use href="#seal"/></svg><span>${t(key)}</span></li>`;
      })
      .join('');
  }

  // Inspector

  _updateInspector() {
    const el = $('hover-inspector');
    const cell = this.hover || this.peek;
    if (this.screen === 'custom' && this.customPreview) {
      el.classList.toggle('hidden', !cell); if (!cell) return;
      const stage = this.customPreview.stage; const terrain = stage.grid[cell.row][cell.col];
      const spot = stage.ambushSpots.find((s) => Math.hypot(s.col - cell.col, s.row - cell.row) <= s.radius);
      el.textContent = t(TERRAIN_CONFIG[terrain].nameKey) + (spot ? ': ' + t(`ambush.${spot.kind}`) + '. ' + t('ambush.info', spot) : ''); return;
    }
    el.classList.toggle('hidden', !this.stage || !cell);
    if (!this.stage || !cell) return;

    const { col, row } = cell;
    const terrain = (this.engine?.stage || this.stage).grid[row][col];
    const cfg = TERRAIN_CONFIG[terrain];
    const parts = [`<strong>${t(cfg.nameKey)}</strong>: ${t(cfg.descKey)}`];

    const spot = (this.engine?.stage || this.stage).ambushSpots?.find((s) => Math.hypot(s.col - col, s.row - row) <= s.radius);
    this.hoverVisibility = spot ? visibleFromSpot(this.engine?.stage || this.stage, spot) : null;
    if (spot) parts.push(`<strong>${t(`ambush.${spot.kind}`)}</strong>: ${t('ambush.info', { capacity: spot.capacity, sight: spot.sight })}`);
    if (terrain === TERRAIN.GATE) {
      const gates = this.engine ? this.engine.stage.gates : this.stage.gates;
      const gate = gates.find((g) => g.col === col && g.row === row);
      if (gate) parts.push(`• ${t('deploy.gate_hp', { hp: Math.ceil(gate.hp), maxHp: gate.maxHp })}`);
    }
    if (this.stage.flagPos.col === col && this.stage.flagPos.row === row) parts.push(`• <strong>${t('deploy.enemy_flag')}</strong>`);

    const units = this.engine
      ? this.engine.units.filter((u) => this._watchUnitVisible(u) && u.alive !== false && !u.fled && Math.floor(u.x) === col && Math.floor(u.y) === row)
      : this.hanDeployments.filter((u) => u.col === col && u.row === row);
    for (const u of units.slice(0, 2)) {
      const health = u.maxHp ? ` ${Math.ceil(u.hp)}/${u.maxHp}` : '';
      let stateTag = '';
      if (u.routed) stateTag = ` · <em>${t('inspect.routed', { reason: t(`rout.reason.${u.routReason || 'losses'}`) })}</em>`;
      else if (u.wavering) stateTag = ` · <em>${t('inspect.wavering')}</em>`;
      else if (u.withdrawal) stateTag = ` · <em>${t('inspect.withdrawal')}</em>`;
      else if (u.fatigueState === 'EXHAUSTED') stateTag = ` · <em>${t('inspect.fatigue_exhausted')}</em>`;
      else if (u.fatigueState === 'WINDED') stateTag = ` · <em>${t('inspect.fatigue_winded')}</em>`;
      if (u.orderLabel) stateTag += ` (${t(`order.${u.orderLabel}`)}${u.orderReason ? ': ' + t(u.orderReason) : ''})`;
      const cInfo = UNIT_COUNTERS[u.type];
      const labelFor = (id) => (UNIT_STATS[id] ? t(UNIT_STATS[id].nameKey) : t(`counter.target.${id}`));
      const counterLine = cInfo
        ? ` (${t('counter.beats')}: ${cInfo.beats.slice(0, 2).map(labelFor).join(', ')} · ${t('counter.fears')}: ${cInfo.fears.slice(0, 2).map(labelFor).join(', ')})`
        : '';
      parts.push(`• <strong>${t(UNIT_STATS[u.type].nameKey)}</strong>${health}${stateTag}${counterLine}`);
    }

    if (this.state === GAME_STATES.DEPLOYMENT && !this.scouted) {
      const hidden = this.chuPlan.placements.some((p) => p.col === col && p.row === row && p.concealedInPrep);
      if (hidden) parts.push(`• <em>${t('deploy.fog_label')}</em>`);
    }

    const badge =
      col <= HAN_DEPLOY_MAX_COL && isDeathGroundTile(this.stage, col, row)
        ? `<span class="death-ground-pill">${t('deploy.death_ground_badge')}</span>`
        : '';
    el.innerHTML = `${parts.join(' ')}${badge}`;
  }

  _showBanner(key, faction = null) {
    const el = $('battle-banner');
    if (!el) return;
    if (key !== this._bannerKey) soundEngine.play(/reason|error|invalid|failed/.test(key) ? 'order.invalid' : 'ui.notice');
    this._bannerKey = key;
    this._bannerFaction = faction;
    el.textContent = t(key);
    el.className = `battle-banner${faction === FACTIONS.HAN ? ' han' : faction === FACTIONS.CHU ? ' chu' : ''}`;
    clearTimeout(this._bannerTimer);
    this._bannerTimer = setTimeout(() => this._hideBanner(), 2800);
  }

  _hideBanner() {
    clearTimeout(this._bannerTimer);
    this._bannerKey = null;
    $('battle-banner')?.classList.add('hidden');
  }

  // Loop and drawing

  _loop(ts) {
    const rawDt = this.lastFrameTs ? Math.min(0.1, Math.max(0, (ts - this.lastFrameTs) / 1000)) : 0;
    this.lastFrameTs = ts;
    this.time += rawDt;

    const onTable = this.screen === 'war' && !this.confirmDialog.open && !this.pauseDialog.open;
    if (onTable) {
      const bounds = this.board.getViewportGridBounds();
      if (bounds) soundEngine.setView((bounds.minX+bounds.maxX)/2,(bounds.minY+bounds.maxY)/2,bounds.maxX-bounds.minX,bounds.maxY-bounds.minY);
    }
    if (onTable && this.state === GAME_STATES.BATTLE && this.engine && !this.engine.finished && !this.battlePaused) {
      const simDelta = rawDt * this.battleSpeed;
      this.simAccumulator = Math.min(this.simAccumulator + simDelta, SIM_FIXED_DT * MAX_SIM_STEPS_PER_FRAME);
      while (this.simAccumulator >= SIM_FIXED_DT && !this.engine.finished) {
        this.engine.stepTick();
        this.simAccumulator -= SIM_FIXED_DT;
      }
      this.renderAlpha = this.engine.finished ? 1 : this.simAccumulator / SIM_FIXED_DT;
      this.fx.update(simDelta);
      if (this.engine.stratagems.fireZones?.length) {
        for (const fz of this.engine.stratagems.fireZones) {
          if (Math.random() < 0.35) this.fx.spawnSmoke(fz.x + (Math.random() - 0.5) * 1.4, fz.y + (Math.random() - 0.5) * 1.4, 2, true);
        }
      }
      const activeClash = this.engine.units.some((u) => u.alive && u.hitFlash > 0);
      let mounted=0, engineers=0, towers=0, ranks=0;
      for (const u of this.engine.units) if (u.alive && !u.routed) {
        if (UNIT_STATS[u.type]?.isMounted) mounted++;
        if (u.type === UNIT_TYPES.ENGINEER) engineers++;
        if (u.type === UNIT_TYPES.SIEGE_TOWER) towers++;
        if (!UNIT_STATS[u.type]?.isMounted && u.type !== UNIT_TYPES.SIEGE_TOWER) ranks++;
      }
      const weather = this.engine.weather?.active || [];
      soundEngine.tickBattlePulse(rawDt, activeClash ? .8 : .12, this.engine.phase, {
        mounted,engineers,towers,ranks,rain:weather.some(e=>e.kind==='RAIN'),fire:Boolean(this.engine.stratagems.fireZones?.length || this.engine.enemyStratagems?.fireZones?.length || this.engine.activeFires?.length || weather.some(e=>e.kind==='FOREST_FIRE'))
      });
      this._updateBattleUI();
    } else if (onTable && !this.battlePaused) {
      this.fx.update(rawDt);
    }

    if (this.screen === 'custom' && this.customPreview) this.board.frame(this.time, { x: 0, y: 0 }, (g, proj, density) => this._paintCustomBoard(g, proj, density));
    if (this.screen === 'war') {
      if (this.watchMode && this.engine && this.watchCamera && this.watchCamera !== 'NONE' && !this.board.pointers.size && ts >= (this.watchCameraNext || 0)) {
        const visible = this.engine.units.filter((u) => u.alive && !u.routed && this._watchUnitVisible(u));
        const focus = this.watchCamera === 'CLASH' ? visible.filter((u) => u.hitFlash > 0) : visible.filter((u) => u.faction === this.watchCamera);
        const pool = focus.length ? focus : visible;
        if (pool.length) this.board.centerOn(pool.reduce((n, u) => n + u.x, 0) / pool.length, pool.reduce((n, u) => n + u.y, 0) / pool.length, Math.max(1.6, this.board.zoom));
        this.watchCameraNext = ts + 350;
      }
      this.board.frame(this.time, this.fx.getShakeOffset(), (g, proj, density) => this._paintBoard(g, proj, density));
      const minimap = $('battle-minimap');
      const showMap = Boolean(this.stage && this.board.zoom > 1.05);
      minimap.classList.toggle('hidden', !showMap);
      if (showMap) {
        const units = this.state === GAME_STATES.BATTLE && this.engine ? this.engine.units.filter((u) => this._watchUnitVisible(u)) : this.hanDeployments;
        const stage = this.state === GAME_STATES.BATTLE && this.engine ? this.engine.stage : this.stage;
        drawMinimap(minimap.getContext('2d'), stage, units, this.board.getViewportGridBounds(), minimap.width, minimap.height);
      }
    }
    this._pollGamepad(ts);
    requestAnimationFrame((next) => this._loop(next));
  }

  _paintCustomBoard(g, proj, density) {
    const stage = this.customPreview.stage;
    this.livingBoard.ground(g, stage, null, proj, this.time, this.settings.quality, this.board.calm);
    drawMechanics(g, stage, null, proj, this.time); drawGates(g, stage.gates, proj, density); drawFlag(g, stage, proj, this.time);
    drawObjectives(g, stage, null, proj, this.time);
    renderUnits(g, [...this.customPreview.hanDeployments, ...this.customPreview.chuPlan.placements.map((p) => ({ ...p, faction: FACTIONS.CHU, x: p.col + .5, y: p.row + .5 }))], proj, this.time, { isPrepPhase: true, scouted: true, density });
    const policy = reservePolicy(stage);
    for (const faction of [FACTIONS.HAN, FACTIONS.CHU]) for (let i = 0; i < policy[faction === FACTIONS.HAN ? 'han' : 'chu']; i++) {
      const at = reserveEntry(stage, faction, i ? 10 : 3); if (!at) continue;
      const [x, y] = proj.center(at.col, at.row); const c = proj.c;
      g.save(); g.strokeStyle = faction === FACTIONS.HAN ? `rgb(${HAN})` : `rgb(${CHU})`; g.fillStyle = '#f1e9d6'; g.lineWidth = 2;
      g.beginPath(); g.arc(x, y, c * .5, 0, Math.PI * 2); g.fill(); g.stroke(); g.fillStyle = g.strokeStyle; g.font = 'bold 10px sans-serif'; g.textAlign = 'center'; g.fillText(String(i + 1), x, y + 3); g.restore();
    }
    this.livingBoard.air(g, stage, null, proj, this.time, this.settings.quality, this.board.calm);
  }

  _paintBoard(g, proj, density) {
    const fighting = this.state === GAME_STATES.BATTLE || this.state === GAME_STATES.RESULT;
    const stage = fighting && this.engine ? this.engine.stage : this.stage;
    const visibleUnits = fighting ? this.engine.units.filter((u) => this._watchUnitVisible(u)) : this.hanDeployments;
    this.livingBoard.ground(g, stage, fighting ? this.engine : null, proj, this.time, this.settings.quality, this.board.calm, this.watchMode ? (u) => this._watchUnitVisible(u) : null);
    if (this.hoverVisibility && (this.hover || this.peek)) {
      g.save(); g.fillStyle = 'rgba(36,122,104,.1)';
      for (const { col, row } of this.hoverVisibility) { g.beginPath(); proj.corners(col, row, col + 1, row + 1).forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); g.fill(); }
      g.restore();
    }
    drawCommandPlans(g, proj, fighting ? this.engine.commandSystem.columns.filter((c) => this.watchMode ? c.faction === FACTIONS.HAN ? this.watchShowHan : this.watchShowChu : c.faction === FACTIONS.HAN) : this.warPlanDraft?.columns || [], fighting ? this.engine.units : this.hanDeployments);
    drawMechanics(g, stage, fighting ? this.engine : null, proj, this.time);
    drawGates(g, stage.gates, proj, density);
    drawObjectives(g, stage, fighting ? this.engine : null, proj, this.time);
    if (fighting && this.engine) drawSiegeObjects(g, this.engine, proj, this.time, this.renderAlpha);
    const activeTent = (fighting && this.engine ? this.engine.objective.type : stage.campaign?.objective?.type || 'TAKE_TENT') === 'TAKE_TENT';
    drawFlag(g, stage, proj, this.time, fighting && this.engine ? { ratio: this.engine.flagCaptureProgress / CAPTURE.SECONDS, state: this.engine.captureState } : null, activeTent);

    if (this.state === GAME_STATES.DEPLOYMENT) {
      const reserves = this._getReserveCounts();
      if (this.dragging || this.selectedUnitId || UNIT_ORDER.some((type) => reserves[type] > 0)) {
        const cells = [];
        for (let row = 0; row < GRID_ROWS; row++) {
          for (let col = 0; col <= HAN_DEPLOY_MAX_COL; col++) {
            if (this._isValidHanDeployTile(col, row)) cells.push({ col, row, deathGround: isDeathGroundTile(this.stage, col, row) });
          }
        }
        drawDeployZone(g, proj, cells, this.time);
      }
      for (const lc of this.linePreviewCells) {
        drawCellMark(g, proj, lc.col, lc.row, HAN, { fill: 0.25 });
      }
      const selected = this.hanDeployments.find((u) => u.id === this.selectedUnitId);
      if (selected) drawCellMark(g, proj, selected.col, selected.row, GOLD, { fill: 0.22 });
    }

    const pointed = this.hover || (this.keyboardCursor ? this.cursor : null);
    if (pointed) {
      let color = INK;
      if (this.state === GAME_STATES.DEPLOYMENT) {
        const usable = this._unitAt(pointed.col, pointed.row) || this._isValidHanDeployTile(pointed.col, pointed.row);
        color = usable ? HAN : CHU;
      }
      drawCellMark(g, proj, pointed.col, pointed.row, color, { fill: 0.1 });
    }

    if (fighting && this.engine) {
      const alpha = this.state === GAME_STATES.RESULT ? 1 : this.renderAlpha;
      const target = this.hover || this.peek || (this.keyboardCursor ? this.cursor : null);
      const def = this.activeStratagem ? STRATAGEMS[this.activeStratagem] : null;
      if (def?.radius && target) drawTargetArea(g, proj, target.col + 0.5, target.row + 0.5, def.radius, CHU);
      this.fx.renderGround(g, proj);
      renderStratagemEffects(g, this.engine.stratagems, proj, this.time, alpha);
      if (this.engine.enemyStratagems) renderStratagemEffects(g, this.engine.enemyStratagems, proj, this.time, alpha);
      drawNight(g, stage, visibleUnits, proj);
      renderUnits(g, visibleUnits, proj, this.time, {
        motion: !this.board.calm && this.settings.quality !== 'low', zoom: this.board.zoom, tick: this.engine.tick, winner: this.engine.finished ? this.engine.winner : null,
        viewerFaction: this.watchMode && this.watchShowChu && !this.watchShowHan ? FACTIONS.CHU : FACTIONS.HAN,
        revealConcealed: this.watchMode && this.watchShowHan && this.watchShowChu,
        scouted: true,
        alpha,
        density,
        selectedIds: this.selectedBattleIds,
      });
      if (!this.watchMode) {
        drawSelectedOrderLines(g, proj, visibleUnits, this.selectedBattleIds);
        if (this.orderGhostSlots) drawFormationGhosts(g, proj, this.orderGhostSlots, this.orderDragLine);
      }
    } else {
      const enemies = this.chuPlan.placements.map((p, i) => ({
        ...p,
        id: p.id ?? `chu_prep_${i}`,
        faction: FACTIONS.CHU,
        x: p.col + 0.5,
        y: p.row + 0.5,
        facing: Math.PI,
      }));
      renderUnits(g, [...this.hanDeployments, ...enemies], proj, this.time, {
        scouted: this.scouted,
        isPrepPhase: true,
        draggingUnitId: this.dragging?.id ?? null,
        density,
      });
    }

    this.livingBoard.air(g, stage, fighting ? this.engine : null, proj, this.time, this.settings.quality, this.board.calm, this.watchMode ? (u) => this._watchUnitVisible(u) : null);
    drawColumnBadges(g, proj, visibleUnits, fighting ? this.engine.commandSystem.columns : this.warPlanDraft?.columns || [], this.selectedBattleIds, this.board.zoom, this.watchMode);
    if (this.selectionBox) {
      const { a, b } = this.selectionBox; const corners = proj.corners(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
      g.save(); g.strokeStyle = '#247a68'; g.fillStyle = 'rgba(36,122,104,.15)'; g.lineWidth = 2; g.beginPath(); corners.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); g.fill(); g.stroke(); g.restore();
    }
    this.fx.render(g, proj);
  }
}

if (typeof window !== 'undefined') window.__warTableApp = new WarTableApp();
