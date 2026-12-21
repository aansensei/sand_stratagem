// Clear, direct screens for army numbers, deployment strip, and single battle bottom bar.
import { t, i18n } from '../core/i18n.js';
import { DEFENDER_UNITS, FORMATIONS, draftArmy, formationPicture } from '../data/armyPresets.js';
import { FACTIONS, STRATAGEMS, UNIT_ORDER, UNIT_STATS } from '../core/constants.js';
import { unitPortrait } from '../render/figures.js';
import { ArmyCounterList, emptyUnitCounts } from './armyCounterList.js';

const $ = (id) => document.getElementById(id);

function el(tag, key, className = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (key) {
    node.dataset.i18n = key;
    node.textContent = t(key);
  }
  return node;
}

function choice(label, values, keyFor, change) {
  const host = el('label', null, 'simple-choice');
  host.append(el('span', label));
  const select = el('select', null, 'custom-select');
  for (const id of values) {
    const option = el('option', keyFor(id));
    option.value = id;
    select.append(option);
  }
  select.addEventListener('change', () => change(select.value));
  host.append(select);
  return { host, select };
}

function formationRow(onPick) {
  const row = el('div', null, 'formation-row-strip');
  for (const id of FORMATIONS) {
    const btn = el('button', null, 'formation-chip');
    btn.type = 'button';
    btn.dataset.formation = id;
    const img = el('img');
    img.src = formationPicture(id);
    img.alt = '';
    img.width = 40;
    img.height = 32;
    btn.append(img, el('span', `formation.${id}`));
    btn.addEventListener('click', () => {
      onPick(id);
      for (const b of row.children) b.setAttribute('aria-pressed', String(b === btn));
    });
    row.append(btn);
  }
  return row;
}

const ORDER_ICONS = {
  MOVE: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h12m-5-5 5 5-5 5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  ATTACK_MOVE: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19L19 5M14 5h5v5M5 5l6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  HOLD: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 4v5c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V7l7-4z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/></svg>',
  FALL_BACK: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H7m5-5-5 5 5 5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

export class SimpleSetup {
  constructor(app) {
    this.app = app;
    this.watchTab = 'HAN';
    this.warDrawers = [];
    this.buildMenu();
    this.buildCustom();
    this.buildWar();
    this.installTips();
  }

  // Keep the main menu untouched; add only a Done button to Guide and Settings sheets.
  buildMenu() {
    for (const name of ['guide', 'settings']) {
      const sheet = document.querySelector(`[data-screen="${name}"] .ink-sheet`);
      if (!sheet) continue;
      const done = el('button', 'simple.done', 'cta-brush simple-primary');
      done.addEventListener('click', () => this.app.goBack());
      sheet.append(done);
    }
  }

  buildCustom() {
    const app = this.app;
    const sheet = document.querySelector('.custom-sheet');
    const launch = $('btn-custom-launch');
    const oldNodes = [...sheet.children].filter((node) => node !== launch);

    // Keep advanced/legacy controls in DOM for bindings but out of the main flow
    this.customHidden = el('div', null, 'hidden');
    this.customHidden.append(...oldNodes);
    // Stays in the document so the controls inside can be found by id while the screen is built
    sheet.append(this.customHidden);
    $('custom-toggle-controls')?.classList.add('hidden');

    this.customMain = el('div', null, 'simple-custom');

    // Compact map selector row
    const maps = el('div', null, 'simple-maps-row');
    const row = el('div', null, 'map-cards');
    const mapImages = {
      FORTRESS: '<path d="M20 18h55v40H20zM17 18v-6m20 6v-6m20 6v-6m20 6v-6" stroke="#564e46" stroke-width="8" fill="none"/><path d="M45 60V40h10v20" stroke="#b83025" stroke-width="7"/>',
      OPEN: '<path d="M0 55Q30 24 60 49T100 38V80H0" fill="#a89268"/><path d="M0 64Q30 45 65 60T100 58V80H0" fill="#4f6348"/>',
      RIVER: '<path d="M48 0Q10 30 56 44T45 80" stroke="#4d7c8a" stroke-width="18" fill="none"/><path d="M22 37h52" stroke="#b8902f" stroke-width="8"/>',
      RUINS: '<path d="M16 57V27h16v14h13V20h12v37m10 0V36h14v21" fill="#887b69"/><path d="M0 62h100" stroke="#4f6348" stroke-width="8"/>',
    };
    for (const id of Object.keys(mapImages)) {
      const b = el('button', null, 'map-card');
      b.type = 'button';
      b.dataset.mapPreset = id;
      const img = el('img');
      img.alt = '';
      img.src = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 80"><rect width="100" height="80" fill="#e9dfc9"/>${mapImages[id]}</svg>`)}`;
      b.append(img, el('span', `customChoice.${id}`));
      b.addEventListener('click', () => {
        app.customCfg.source = 'SEEDED';
        app.customCfg.preset = id;
        app._renderCustom();
      });
      row.append(b);
    }
    const dice = el('button', null, 'ink-btn map-dice');
    dice.type = 'button';
    dice.textContent = '⚄';
    dice.dataset.i18nTitle = 'hud.new_seed';
    dice.addEventListener('click', () => $('btn-custom-reroll').click());
    row.append(dice);
    maps.append(row);

    const diffLabel = $('custom-ai-diff').closest('label');
    diffLabel.querySelector('span').dataset.i18n = 'simple.difficulty';
    diffLabel.className = 'simple-choice custom-diff-row';

    // Reusable per-unit counter list front and centre for Custom Battle
    const customCounterHost = el('div', null, 'custom-counter-host');
    this.customCounter = new ArmyCounterList(customCounterHost, {
      faction: FACTIONS.HAN,
      onPreset: (presetId) => { app.customCfg.armyPreset = presetId; },
      onChange: (counts) => {
        app.customCfg.hanCounts = counts;
        app._renderCustom();
      },
    });
    this.customMain.append(maps, diffLabel, customCounterHost);

    // Watch mode: Han / Chu tabs + same ArmyCounterList for both sides
    this.watchMain = el('div', null, 'watch-setup-root hidden');
    const tabBar = el('div', null, 'watch-side-tabs');
    this.watchTabBtns = {};
    for (const side of ['HAN', 'CHU']) {
      const btn = el('button', `simple.side.${side}`, `watch-tab-btn side-${side.toLowerCase()}`);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.watchTab = side;
        this.sync();
      });
      tabBar.append(btn);
      this.watchTabBtns[side] = btn;
    }
    this.watchMain.append(tabBar);

    this.watchSides = {};
    this.watchCounters = {};
    for (const side of ['HAN', 'CHU']) {
      const pane = el('div', null, `watch-side-pane side-${side.toLowerCase()}`);
      const metaRow = el('div', null, 'watch-meta-row');
      const commander = choice('watch.commander', ['BALANCED', 'AGGRESSIVE', 'CAUTIOUS', 'SENSEI'], (id) => `commander.${side}.${id}`, (value) => {
        app.customCfg[side === 'HAN' ? 'attackerTemper' : 'enemyTemper'] = value;
        app._renderCustom();
      });
      const formation = choice('simple.formation', ['AUTO', ...FORMATIONS], (id) => id === 'AUTO' ? 'simple.auto' : `formation.${id}`, (value) => {
        app.customCfg[`${side.toLowerCase()}Formation`] = value;
        app._renderCustom();
      });
      metaRow.append(commander.host, formation.host);

      const counterHost = el('div', null, 'watch-counter-host');
      const counter = new ArmyCounterList(counterHost, {
        faction: side === 'HAN' ? FACTIONS.HAN : FACTIONS.CHU,
        onPreset: (presetId) => { app.customCfg[`${side.toLowerCase()}Army`] = presetId; },
        onChange: (counts) => {
          app.customCfg[`${side.toLowerCase()}Counts`] = counts;
          app._renderCustom();
        },
      });
      pane.append(metaRow, counterHost);
      this.watchMain.append(pane);
      this.watchSides[side] = { pane, commander, formation };
      this.watchCounters[side] = counter;
    }

    const scroll = el('div', null, 'setup-scroll');
    scroll.append(this.customMain, this.watchMain, this.customHidden);
    launch.classList.add('simple-primary');
    sheet.replaceChildren(scroll, launch);
  }

  buildWar() {
    const app = this.app;

    // 1. Army screen (#panel-logistics): counter list front and centre, Deploy button, two short rows (Formations & Stratagems)
    const panelLogi = $('panel-logistics');
    const logiScroll = panelLogi.querySelector('.ledger-scroll');
    const loadoutList = $('loadout-list');
    const loadoutCount = $('loadout-count');
    const oldLogiNodes = [...logiScroll.children];

    // Keep legacy nodes hidden so existing DOM lookups stay safe
    const hiddenLogi = el('div', null, 'hidden');
    for (const node of oldLogiNodes) hiddenLogi.append(node);

    const warCounterHost = el('div', null, 'war-counter-host');
    this.warCounter = new ArmyCounterList(warCounterHost, {
      faction: FACTIONS.HAN,
      onPreset: (presetId) => {
        app.armyPreset = presetId;
      },
      onChange: (counts) => {
        app.hanReserveRosters = [];
        app.recruited = { ...counts };
        app.hanDeployments = [];
        app._updateLogisticsUI();
      },
    });

    const btnDeploy = $('btn-to-deploy');
    btnDeploy.classList.add('simple-primary', 'big-action-btn');
    const deploySpan = btnDeploy.querySelector('span');
    if (deploySpan) {
      deploySpan.dataset.i18n = 'army.goDeploy';
      deploySpan.textContent = t('army.goDeploy');
    }

    // Two short rows directly under the Deploy button: Formations & Stratagems
    const formSection = el('div', null, 'short-row-block');
    formSection.append(el('span', 'simple.formation', 'short-row-label'));
    // A new shape drops the placed squads so the next deploy lines them up in it
    this.warFormationRow = formationRow((id) => { app.formation = id; app.hanDeployments = []; });
    formSection.append(this.warFormationRow);

    const skillSection = el('div', null, 'short-row-block');
    const skillHead = el('div', null, 'short-row-head');
    skillHead.append(el('span', 'simple.skills', 'short-row-label'), loadoutCount);
    loadoutList.classList.add('short-skill-row');
    skillSection.append(skillHead, loadoutList);

    const logiBottom = panelLogi.querySelector('.ledger-bottom');
    const needUnitNote = $('need-unit-note');
    const oldStatStrip = panelLogi.querySelector('.stat-strip');
    if (oldStatStrip) oldStatStrip.classList.add('hidden');
    logiScroll.replaceChildren(formSection, warCounterHost, needUnitNote, btnDeploy, skillSection, hiddenLogi);
    if (logiBottom) logiBottom.classList.add('hidden');

    // 2. Deploy screen (#panel-deployment): map large, remaining squads in one strip at bottom, Fight button
    const panelDeploy = $('panel-deployment');
    const deployScroll = panelDeploy.querySelector('.ledger-scroll');
    const reserveTray = $('reserve-tray');
    const btnAutoDeploy = $('btn-auto-deploy');
    const btnClearDeploy = $('btn-clear-deploy');
    const btnFight = $('btn-start-battle');
    const needDeployNote = $('need-deploy-note');
    const allDeployed = $('all-deployed');

    btnFight.classList.add('simple-primary', 'big-action-btn');
    const fightSpan = btnFight.querySelector('span');
    if (fightSpan) {
      fightSpan.dataset.i18n = 'deploy.goFight';
      fightSpan.textContent = t('deploy.goFight');
    }
    btnAutoDeploy.dataset.i18n = 'simple.deploy';
    btnAutoDeploy.textContent = t('simple.deploy');

    const hiddenDeploy = el('div', null, 'hidden');
    for (const child of [...panelDeploy.children]) {
      if (child !== deployScroll) hiddenDeploy.append(child);
    }
    for (const child of [...deployScroll.children]) {
      if (child !== reserveTray && child !== allDeployed) hiddenDeploy.append(child);
    }

    const deployStrip = el('div', null, 'deploy-bottom-strip');
    const trayWrap = el('div', null, 'deploy-tray-wrap');
    trayWrap.append(reserveTray, allDeployed);
    const deployActions = el('div', null, 'deploy-strip-actions');
    deployActions.append(needDeployNote, btnAutoDeploy, btnClearDeploy, btnFight);
    this.deployFormationRow = formationRow((id) => { app._useFormation(id); });
    deployStrip.append(this.deployFormationRow, trayWrap, deployActions);
    panelDeploy.replaceChildren(deployStrip, hiddenDeploy);

    // 3. Battle screen: map fills screen, one bottom bar only (unit type buttons, 4 big orders, 5 stratagems)
    const panelBattle = $('panel-battle');
    const stratagemList = $('stratagem-list');
    const topbar = document.querySelector('.war-screen .topbar');
    const speedRow = panelBattle.querySelector('.speed-row');
    const countsStrip = panelBattle.querySelector('.stat-strip');

    // Place compact pause/speed and live army counts in the top bar for Battle phase only
    this.battleTopStrip = el('div', null, 'battle-top-controls hidden');
    this.battleTopStrip.append(countsStrip, speedRow);
    topbar.append(this.battleTopStrip);

    // Single bottom bar for Battle phase
    this.battleBottomBar = el('div', null, 'battle-bottom-bar hidden');
    this.battleBottomBar.id = 'battle-bottom-bar';

    this.typeSelectRow = el('div', null, 'battle-type-row');
    this.orderBtnRow = el('div', null, 'battle-order-row');
    this.orderButtons = {};
    const orderDefs = [
      { kind: 'MOVE', key: 'order.btn.move' },
      { kind: 'ATTACK_MOVE', key: 'order.btn.attack' },
      { kind: 'HOLD', key: 'order.btn.hold' },
      { kind: 'FALL_BACK', key: 'order.btn.fallback' },
    ];
    for (const def of orderDefs) {
      const btn = el('button', null, `battle-order-btn order-${def.kind.toLowerCase()}`);
      btn.type = 'button';
      btn.dataset.orderKind = def.kind;
      const iconWrap = el('span', null, 'order-icon');
      iconWrap.innerHTML = ORDER_ICONS[def.kind];
      const textEl = el('span', def.key, 'order-word');
      btn.append(iconWrap, textEl);
      btn.addEventListener('click', () => app._onBottomOrderClick(def.kind));
      this.orderBtnRow.append(btn);
      this.orderButtons[def.kind] = btn;
    }

    stratagemList.classList.add('battle-stratagem-strip');
    this.battleBottomBar.append(this.typeSelectRow, this.orderBtnRow, stratagemList);
    document.querySelector('.war-screen').append(this.battleBottomBar);

    // Hide minimap by default so nothing else is open during battle
    $('battle-minimap')?.classList.add('hidden');
  }

  // Never block the screen with a modal tutorial popup
  showGuide() {}

  installTips() {
    this.tip = el('div', null, 'simple-tip hidden');
    this.tip.setAttribute('role', 'status');
    document.body.append(this.tip);
    const hide = () => { clearTimeout(this.tipTimer); this.tip.classList.add('hidden'); };
    document.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch') return;
      const target = event.target.closest('[title]');
      if (!target?.title) return;
      this.tipTimer = setTimeout(() => { this.tip.textContent = target.title; this.tip.classList.remove('hidden'); }, 500);
    }, true);
    for (const type of ['pointerup', 'pointercancel', 'pointermove']) document.addEventListener(type, hide, true);
  }

  syncWarLogistics() {
    const app = this.app;
    if (!app.stage || !this.warCounter) return;
    const foodBudget = Math.max(0, app.stage.playerProvisions - app._getBesiegeProvisionsCost());
    const goldBudget = Math.max(0, app.stage.playerGold - (app.scouted ? 120 : 0));
    this.warCounter.sync({
      counts: app.recruited,
      allowed: app.unlocks?.units || UNIT_ORDER,
      goldBudget,
      foodBudget,
      maxSquads: 48,
      foodEnabled: true,
      activePreset: app.armyPreset,
    });
    for (const btn of this.warFormationRow.children) {
      btn.setAttribute('aria-pressed', String(btn.dataset.formation === (app.formation || '')));
    }
  }

  syncBattleBar() {
    const app = this.app;
    const inBattle = app.screen === 'war' && app.state === 'BATTLE';
    const watch = Boolean(app.watchMode);
    this.battleTopStrip.classList.toggle('hidden', !inBattle);
    this.battleBottomBar.classList.toggle('hidden', !inBattle);
    if (!inBattle || !app.engine) return;

    this.typeSelectRow.classList.toggle('hidden', watch);
    this.orderBtnRow.classList.toggle('hidden', watch);

    if (!watch) {
      const livingHan = app.engine.units.filter((u) => u.faction === FACTIONS.HAN && u.alive && !u.fled);
      const countsByType = new Map();
      for (const u of livingHan) countsByType.set(u.type, (countsByType.get(u.type) || 0) + 1);
      const presentTypes = UNIT_ORDER.filter((type) => countsByType.has(type));
      const key = `${presentTypes.map((tp) => `${tp}:${countsByType.get(tp)}`).join('|')}|${app.selectedBattleIds.size}|${[...app.selectedBattleIds].join(',')}|${i18n.lang}`;
      if (this._lastTypeBarKey !== key) {
        this._lastTypeBarKey = key;
        this.typeSelectRow.innerHTML = '';

        // All button
        const allBtn = el('button', null, 'type-sel-btn');
        allBtn.type = 'button';
        const allSelected = livingHan.length > 0 && livingHan.every((u) => app.selectedBattleIds.has(u.id));
        allBtn.setAttribute('aria-pressed', String(allSelected));
        const allLabel = el('span', 'order.btn.all');
        const allCount = el('strong', null, 'type-sel-count');
        allCount.textContent = String(livingHan.length);
        allBtn.append(allLabel, allCount);
        allBtn.addEventListener('click', () => app._selectBattleType('ALL'));
        this.typeSelectRow.append(allBtn);

        for (const type of presentTypes) {
          const btn = el('button', null, 'type-sel-btn');
          btn.type = 'button';
          btn.dataset.unitType = type;
          const typeUnits = livingHan.filter((u) => u.type === type);
          const isSel = typeUnits.length > 0 && typeUnits.every((u) => app.selectedBattleIds.has(u.id)) && app.selectedBattleIds.size === typeUnits.length;
          btn.setAttribute('aria-pressed', String(isSel));
          const img = el('img', null, 'type-sel-pic');
          img.alt = t(UNIT_STATS[type].nameKey);
          img.src = unitPortrait(type, FACTIONS.HAN);
          const cnt = el('strong', null, 'type-sel-count');
          cnt.textContent = String(countsByType.get(type));
          btn.title = t(UNIT_STATS[type].nameKey);
          btn.append(img, cnt);
          btn.addEventListener('click', () => app._selectBattleType(type));
          this.typeSelectRow.append(btn);
        }
      }

      const hasSel = app.selectedBattleIds.size > 0;
      for (const [kind, btn] of Object.entries(this.orderButtons)) {
        btn.disabled = !hasSel && kind !== 'MOVE' && kind !== 'ATTACK_MOVE';
        btn.setAttribute('aria-pressed', String(app.battleOrderMode === kind));
        const word = btn.querySelector('.order-word');
        if (word && word.dataset.i18n) word.textContent = t(word.dataset.i18n);
      }
    }
  }

  sync() {
    const app = this.app;
    for (const btn of this.deployFormationRow?.children || []) {
      btn.setAttribute('aria-pressed', String(btn.dataset.formation === app.formation));
    }
    const isWatch = Boolean(app.watchSetup);
    this.customMain.classList.toggle('hidden', isWatch);
    this.watchMain.classList.toggle('hidden', !isWatch);

    for (const button of this.customMain.querySelectorAll('[data-map-preset]')) {
      button.setAttribute('aria-pressed', String(button.dataset.mapPreset === (app.customCfg.preset || 'FORTRESS')));
    }

    if (!isWatch) {
      if (!app.customCfg.hanCounts) {
        app.customCfg.hanCounts = draftArmy(app.customCfg.playerGold || 1400, app.customCfg.playerProvisions || 650, UNIT_ORDER, app.customCfg.armyPreset || 'BALANCED');
      }
      this.customCounter.sync({
        counts: app.customCfg.hanCounts,
        allowed: UNIT_ORDER,
        goldBudget: app.customCfg.playerGold || 1400,
        foodBudget: app.customCfg.playerProvisions || 650,
        maxSquads: 48,
        foodEnabled: true,
        activePreset: app.customCfg.armyPreset || null,
      });
    } else {
      for (const side of ['HAN', 'CHU']) {
        const isHan = side === 'HAN';
        const refs = this.watchSides[side];
        const active = this.watchTab === side;
        this.watchTabBtns[side].setAttribute('aria-pressed', String(active));
        refs.pane.classList.toggle('hidden', !active);
        const temper = app.customCfg[isHan ? 'attackerTemper' : 'enemyTemper'] || 'BALANCED';
        refs.commander.select.value = temper;
        refs.formation.select.value = app.customCfg[`${side.toLowerCase()}Formation`] || 'AUTO';
        const key = `${side.toLowerCase()}Counts`;
        const gold = isHan ? (app.customCfg.playerGold || 1400) : (app.customCfg.enemyBudget || 1300);
        const food = isHan ? (app.customCfg.playerProvisions || 650) : 99999;
        const allowed = isHan ? UNIT_ORDER : DEFENDER_UNITS;
        if (!app.customCfg[key]) {
          const preset = app.customCfg[`${side.toLowerCase()}Army`];
          app.customCfg[key] = draftArmy(gold, food, allowed, !preset || preset === 'AUTO' ? 'BALANCED' : preset);
        }
        this.watchCounters[side].sync({
          counts: app.customCfg[key],
          allowed,
          goldBudget: gold,
          foodBudget: food,
          maxSquads: 48,
          foodEnabled: isHan,
          activePreset: app.customCfg[`${side.toLowerCase()}Army`] || null,
        });
      }
    }

    i18n.applyToDOM(this.customMain);
    i18n.applyToDOM(this.watchMain);
  }

  resetWar() {
    for (const drawer of this.warDrawers) drawer.open = false;
  }
}
