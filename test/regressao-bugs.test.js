'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeClient, registerCompany } = require('./helpers');

test('regressão: checklist aceita payload do frontend (id/answer) e itemId/ok', async () => {
  const gestor = makeClient({ startAt: '2026-12-22T12:00:00Z' });
  await registerCompany(gestor);
  const eq = (await gestor.post('/api/equipment', { type: 'empilhadeira', code: 'EMP-99', name: 'Empilhadeira 99' })).body.equipment;
  const chk = (await gestor.post('/api/checklists', { equipmentId: eq.id, title: 'Diário', items: ['Bateria', 'Freio'] })).body.checklist;
  const submitted = await gestor.post(`/api/checklists/${chk.id}/submit`, {
    items: chk.items.map((i, idx) => ({ id: i.id, label: i.label, ok: idx === 0, answer: idx === 0 ? 'ok' : 'nao_ok', note: '' })),
    answers: chk.items.map((i, idx) => ({ id: i.id, label: i.label, ok: idx === 0, answer: idx === 0 ? 'ok' : 'nao_ok', note: '' })),
  });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.checklist.status, 'concluido');
  assert.equal(submitted.body.checklist.nonConformities.length, 1);
});

test('regressão: peso total enviado pelo formulário é armazenado (não 0kg)', async () => {
  const gestor = makeClient({ startAt: '2026-12-22T12:00:00Z' });
  await registerCompany(gestor);
  const created = await gestor.post('/api/materials', {
    code: 'PESO-1', name: 'Caixa pesada', quantity: 10, totalWeightKg: 45.5, weight: 45.5,
    address: { aisle: 'B', module: '04', level: '2', bay: '01' },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.material.totalWeightKg, 45.5);
  assert.equal(created.body.material.addressText, 'B-04-2-01');
  const patched = await gestor.patch(`/api/materials/${created.body.material.id}`, { quantity: 10, totalWeightKg: 60 });
  assert.equal(patched.body.material.totalWeightKg, 60);
  const kpis = await gestor.get('/api/kpis');
  assert.equal(kpis.body.kpis ? kpis.body.kpis.materials.totalWeightKg : kpis.body.materials.totalWeightKg, 60);
});

test('regressão frontend: endereço usa addressText e peso usa totalWeightKg, checklist envia itemId', () => {
  const front = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.match(front, /addressText/);
  assert.match(front, /totalWeightKg/);
  assert.match(front, /itemId: pick\(i/);
  assert.doesNotMatch(front, /address: \(m\) => pick\(m, \["address"/);
});

test('regressão: criar checklist aceita equipment pelo nome Esteira 03 e frontend envia equipmentId', async () => {
  const gestor = makeClient({ startAt: '2026-12-22T12:00:00Z' });
  await registerCompany(gestor);
  const eq = (await gestor.post('/api/equipment', { type: 'esteira', code: 'EST-03', name: 'Esteira 03' })).body.equipment;
  const byName = await gestor.post('/api/checklists', { equipment: 'Esteira 03', title: 'Inspeção Esteira 03', items: ['Correia', 'Motor'] });
  assert.equal(byName.status, 201);
  assert.equal(byName.body.checklist.equipmentId, eq.id);
  assert.equal(byName.body.checklist.equipmentName, 'Esteira 03');
  const byCode = await gestor.post('/api/checklists', { equipment: 'EST-03', title: 'Inspeção por código', items: ['Sensor'] });
  assert.equal(byCode.status, 201);
  const front = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.match(front, /name="equipmentId" required/);
  assert.match(front, /body: \{ title: fd\.get\("title"\)\.trim\(\), equipmentId,/);
});
