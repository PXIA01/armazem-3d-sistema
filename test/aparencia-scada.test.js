'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');

test('aparência SCADA: paleta e painéis da demonstração', () => {
  const css = read('styles.css');
  for (const token of ['#101a2a', '#05080f', 'rgba(120,170,255,.20)', 'border-radius:14px',
    '#3593f7', '#1f6fd6', '#2ee59d', '#ff3b4e']) assert.ok(css.includes(token), token);
  assert.match(css, /\.hud-kpis/);
  assert.match(css, /\.yaxis-hud/);
  assert.match(css, /\.view-dock/);
});

test('aparência SCADA: HUD com KPIs, busca, alarmes, Eixo Y, zoom e vistas', () => {
  const front = read('app.js');
  for (const token of ['SCADA <span>3D</span> · ARMAZÉM', 'hud-kpis', 'hud-alarms',
    'Eixo Y · Altura', 'data-ypreset', 'zoom-in', 'view-dock', 'ARMAZÉM']) {
    assert.ok(front.includes(token), token);
  }
  assert.doesNotMatch(front, /transelevador/i);
  assert.doesNotMatch(front, /dados simulados|selo de demonstração/i);
});

test('aparência SCADA: cena com racks, caixas e esteiras de bordas amarelas', () => {
  const front = read('app.js');
  assert.match(front, /rgba\(150,178,214/); // racks cinza-azulados
  assert.match(front, /#d97706/); // caixas laranja/marrom
  assert.match(front, /#eab308/); // bordas amarelas das esteiras
  assert.match(front, /fillText\("ARMAZÉM"/); // letreiro no piso
});
