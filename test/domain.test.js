'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeClient, registerCompany, inviteAndRegister } = require('./helpers');

async function setup() {
  const gestor = makeClient({ startAt: '2026-12-18T12:00:00Z' });
  const reg = await registerCompany(gestor, { capacityAddresses: 100 });
  return { gestor, reg };
}

test('materiais: CRUD gestor, peso total calculado, busca, operador só lê', async () => {
  const { gestor } = await setup();
  const { client: operador } = await inviteAndRegister(gestor);
  const created = await gestor.post('/api/materials', {
    code: 'MAT-100', name: 'Caixa grande', lot: 'L9', quantity: 10, unit: 'cx',
    unitWeightKg: 2.5, address: { aisle: 'A', module: '01', level: '2', bay: '03' },
    position: { x: 1, y: 3.2, z: 5 }, status: 'disponivel', expiresAt: '2027-06-01',
  });
  assert.equal(created.status, 201);
  const m = created.body.material;
  assert.equal(m.totalWeightKg, 25);
  assert.equal(m.addressText, 'A-01-2-03');
  assert.ok(m.updatedAt);
  // duplicado na mesma empresa
  assert.equal((await gestor.post('/api/materials', { code: 'mat-100', name: 'Outra' })).status, 409);
  // operador não escreve
  assert.equal((await operador.post('/api/materials', { code: 'X', name: 'Y' })).status, 403);
  assert.equal((await operador.patch(`/api/materials/${m.id}`, { quantity: 1 })).status, 403);
  assert.equal((await operador.del(`/api/materials/${m.id}`)).status, 403);
  // busca por código/nome/lote/endereço/id
  for (const q of ['MAT-100', 'caixa', 'L9', 'A-01', m.id]) {
    const res = await operador.get(`/api/materials?q=${encodeURIComponent(q)}`);
    assert.equal(res.body.materials.length, 1, `busca ${q}`);
  }
  assert.equal((await operador.get('/api/materials?q=inexistente')).body.materials.length, 0);
  // patch recalcula peso
  const patched = await gestor.patch(`/api/materials/${m.id}`, { quantity: 4 });
  assert.equal(patched.body.material.totalWeightKg, 10);
  // endereço como string
  const strAddr = await gestor.post('/api/materials', { code: 'MAT-101', name: 'Saco', address: 'Galpão 2 fundo' });
  assert.equal(strAddr.body.material.addressText, 'Galpão 2 fundo');
  assert.equal((await gestor.del(`/api/materials/${strAddr.body.material.id}`)).status, 200);
  assert.equal((await gestor.get('/api/materials')).body.materials.length, 1);
});

test('importação CSV com erros por linha', async () => {
  const { gestor } = await setup();
  const csv = [
    'code,name,lot,quantity,unit,unitWeightKg,address,status',
    'IMP-1,"Parafuso, caixa",L1,100,cx,1.5,A-01-1-01,disponivel',
    'IMP-2,Porca,L2,50,un,0.2,A-01-1-02,disponivel',
    'IMP-1,Duplicado,L3,1,un,1,A-01-1-03,disponivel',
    ',Sem código,L4,1,un,1,,disponivel',
  ].join('\n');
  const res = await gestor.post('/api/materials/import', { csv });
  assert.equal(res.status, 200);
  assert.equal(res.body.imported, 2);
  assert.equal(res.body.skipped, 2);
  assert.equal(res.body.errors.length, 2);
  const list = await gestor.get('/api/materials?q=IMP');
  assert.equal(list.body.materials.length, 2);
  assert.equal(list.body.materials[0].name, 'Parafuso, caixa');
  assert.equal(list.body.materials[0].totalWeightKg, 150);
});

test('equipamentos: tipos validados, escrita só gestor', async () => {
  const { gestor } = await setup();
  const { client: operador } = await inviteAndRegister(gestor);
  const ok = await gestor.post('/api/equipment', { type: 'esteira', code: 'EST-09', name: 'Esteira 09', area: 'Separação' });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.equipment.status, 'operacional');
  assert.equal((await gestor.post('/api/equipment', { type: 'drone', code: 'D1', name: 'Drone' })).status, 400);
  assert.equal((await operador.post('/api/equipment', { type: 'shuttle', code: 'S1', name: 'S' })).status, 403);
  const patched = await gestor.patch(`/api/equipment/${ok.body.equipment.id}`, { status: 'manutencao' });
  assert.equal(patched.body.equipment.status, 'manutencao');
  assert.equal((await gestor.get('/api/equipment')).body.equipment.length, 1);
  assert.equal((await gestor.del(`/api/equipment/${ok.body.equipment.id}`)).status, 200);
});

test('checklist: gestor cria, operador envia com não conformidade, relatório', async () => {
  const { gestor } = await setup();
  const { client: operador, user: opUser } = await inviteAndRegister(gestor);
  const { client: responsavel } = await inviteAndRegister(gestor, { role: 'responsavel', email: 'resp@teste.com', name: 'Resp' });
  const eq = (await gestor.post('/api/equipment', { type: 'empilhadeira', code: 'EMP-01', name: 'Empilhadeira 01' })).body.equipment;
  assert.equal((await operador.post('/api/checklists', { equipmentId: eq.id, title: 'X', items: ['a'] })).status, 403);
  const created = await gestor.post('/api/checklists', {
    equipmentId: eq.id, title: 'Checklist diário',
    items: ['Bateria ok', { label: 'Freio ok' }], assignedTo: opUser.id,
    dueAt: '2026-12-19T12:00:00Z',
  });
  assert.equal(created.status, 201);
  const chk = created.body.checklist;
  assert.equal(chk.status, 'pendente');
  assert.equal(chk.items.length, 2);
  // resposta faltando
  const incomplete = await operador.post(`/api/checklists/${chk.id}/submit`, {
    answers: [{ itemId: chk.items[0].id, ok: true }],
  });
  assert.equal(incomplete.status, 400);
  const submitted = await operador.post(`/api/checklists/${chk.id}/submit`, {
    answers: [
      { itemId: chk.items[0].id, ok: true },
      { itemId: chk.items[1].id, ok: false, note: 'Freio duro' },
    ],
    notes: 'Precisa de manutenção',
  });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.checklist.status, 'concluido');
  assert.equal(submitted.body.checklist.submittedBy, opUser.id);
  assert.ok(submitted.body.checklist.submittedAt);
  assert.equal(submitted.body.checklist.nonConformities.length, 1);
  assert.equal(submitted.body.checklist.nonConformities[0].label, 'Freio ok');
  // reenvio bloqueado
  assert.equal((await operador.post(`/api/checklists/${chk.id}/submit`, { answers: [] })).status, 409);
  // relatório: operador não, responsável sim
  assert.equal((await operador.get('/api/checklists/reports')).status, 403);
  const report = await responsavel.get('/api/checklists/reports');
  assert.equal(report.status, 200);
  assert.equal(report.body.completed, 1);
  assert.equal(report.body.nonConformities, 1);
  assert.equal(report.body.byEquipment[0].equipmentCode, 'EMP-01');
  assert.equal(report.body.recentNonConformities[0].note, 'Freio duro');
});

test('anomalia: fluxo completo com tempos do servidor e notificações', async () => {
  const { gestor } = await setup();
  const { client: operador } = await inviteAndRegister(gestor);
  const { client: responsavel } = await inviteAndRegister(gestor, { role: 'responsavel', email: 'resp@teste.com', name: 'Resp' });
  const created = await operador.post('/api/anomalies', {
    title: 'Esteira parando', type: 'falha_equipamento', area: 'Separação',
    description: 'Para a cada 10 min', priority: 'alta',
  });
  assert.equal(created.status, 201);
  const ano = created.body.anomaly;
  assert.equal(ano.status, 'aberta');
  // gestor e responsável notificados; operador (criador) não
  assert.equal((await gestor.get('/api/notifications')).body.unread, 1);
  assert.equal((await responsavel.get('/api/notifications')).body.unread, 1);
  assert.equal((await operador.get('/api/notifications')).body.unread, 0);
  // operador não aceita
  assert.equal((await operador.post(`/api/anomalies/${ano.id}/accept`)).status, 403);
  // resolver antes de aceitar: conflito
  assert.equal((await responsavel.post(`/api/anomalies/${ano.id}/resolve`, { cause: 'x', action: 'y' })).status, 409);
  gestor.advanceSeconds(90);
  const accepted = await responsavel.post(`/api/anomalies/${ano.id}/accept`);
  assert.equal(accepted.body.anomaly.status, 'aceita');
  assert.equal(accepted.body.anomaly.acceptSeconds, 90);
  assert.ok(accepted.body.anomaly.acceptedAt > ano.createdAt);
  // operador notificado do aceite
  let notifs = await operador.get('/api/notifications');
  assert.equal(notifs.body.unread, 1);
  assert.equal(notifs.body.notifications[0].type, 'anomaly_accepted');
  const started = await responsavel.post(`/api/anomalies/${ano.id}/start`);
  assert.equal(started.body.anomaly.status, 'em_andamento');
  gestor.advanceSeconds(600);
  const resolved = await responsavel.post(`/api/anomalies/${ano.id}/resolve`, {
    cause: 'Sensor desalinhado', action: 'Realinhado e testado',
  });
  assert.equal(resolved.body.anomaly.status, 'resolvida');
  assert.equal(resolved.body.anomaly.resolveSeconds, 690);
  assert.deepEqual(resolved.body.anomaly.events.map((e) => e.type), ['created', 'accepted', 'started', 'resolved']);
  notifs = await operador.get('/api/notifications');
  assert.equal(notifs.body.unread, 2);
  const read = await operador.post('/api/notifications/read', {});
  assert.equal(read.body.updated, 2);
  assert.equal((await operador.get('/api/notifications')).body.unread, 0);
});

test('movimentações ajustam saldo com validação', async () => {
  const { gestor } = await setup();
  const mat = (await gestor.post('/api/materials', { code: 'MOV-1', name: 'Item', quantity: 10, unit: 'un' })).body.material;
  const entrada = await gestor.post('/api/movements', { materialId: mat.id, type: 'entrada', quantity: 5, from: 'Fornecedor' });
  assert.equal(entrada.body.material.quantity, 15);
  assert.equal(entrada.body.movement.balanceAfter, 15);
  const saida = await gestor.post('/api/movements', { materialId: mat.id, type: 'saida', quantity: 3, to: 'Expedição' });
  assert.equal(saida.body.material.quantity, 12);
  const semSaldo = await gestor.post('/api/movements', { materialId: mat.id, type: 'saida', quantity: 999 });
  assert.equal(semSaldo.status, 400);
  const transf = await gestor.post('/api/movements', { materialId: mat.id, type: 'transferencia', quantity: 12, to: 'B-02-1-01' });
  assert.equal(transf.body.material.quantity, 12);
  assert.equal(transf.body.material.addressText, 'B-02-1-01');
  const ajuste = await gestor.post('/api/movements', { materialId: mat.id, type: 'ajuste', quantity: 7, note: 'Inventário' });
  assert.equal(ajuste.body.material.quantity, 7);
  assert.equal((await gestor.get('/api/movements')).body.movements.length, 4);
});

test('KPIs calculados e bootstrap completo', async () => {
  const { gestor } = await setup();
  await gestor.post('/api/seed');
  const kpis = (await gestor.get('/api/kpis')).body;
  assert.equal(kpis.capacityAddresses, 100);
  assert.equal(kpis.occupiedAddresses, 12);
  assert.equal(kpis.occupancyPercent, 12);
  assert.equal(kpis.materials.count, 12);
  assert.ok(kpis.materials.totalWeightKg > 0);
  assert.equal(kpis.movements.total, 12);
  assert.equal(kpis.movements.today, 12);
  assert.equal(kpis.equipment.total, 6);
  assert.equal(kpis.equipment.byStatus.manutencao, 1);
  assert.equal(kpis.checklists.pending, 2);
  assert.equal(kpis.anomalies.byStatus.aberta, 1);
  assert.equal(kpis.anomalies.byPriority.alta, 1);
  assert.equal(kpis.avgAcceptSeconds, null);
  const boot = (await gestor.get('/api/bootstrap')).body;
  for (const key of ['user', 'company', 'materials', 'equipment', 'checklists', 'anomalies', 'kpis', 'notifications', 'movements']) {
    assert.ok(key in boot, `bootstrap.${key}`);
  }
  assert.equal(boot.materials.length, 12);
  assert.ok(boot.materials.every((m) => m.demo === true));
});

test('seed é idempotente e só gestor', async () => {
  const { gestor } = await setup();
  const { client: operador } = await inviteAndRegister(gestor);
  assert.equal((await operador.post('/api/seed')).status, 403);
  const first = await gestor.post('/api/seed');
  assert.equal(first.status, 201);
  assert.equal(first.body.seeded, true);
  const second = await gestor.post('/api/seed');
  assert.equal(second.status, 200);
  assert.equal(second.body.seeded, false);
  assert.equal(second.body.alreadySeeded, true);
  assert.equal((await gestor.get('/api/materials')).body.materials.length, 12);
});

test('isolamento entre empresas em tudo', async () => {
  const { gestor: gestorA } = await setup();
  await gestorA.post('/api/seed');
  const gestorB = gestorA.fork();
  await registerCompany(gestorB, { companyName: 'Empresa B', email: 'gestor@b.com', name: 'Gestor B' });
  // B não vê nada de A
  assert.equal((await gestorB.get('/api/materials')).body.materials.length, 0);
  assert.equal((await gestorB.get('/api/equipment')).body.equipment.length, 0);
  assert.equal((await gestorB.get('/api/anomalies')).body.anomalies.length, 0);
  assert.equal((await gestorB.get('/api/users')).body.users.length, 1);
  const bootB = (await gestorB.get('/api/bootstrap')).body;
  assert.equal(bootB.kpis.materials.count, 0);
  // B não mexe em registro de A nem adivinhando o id
  const matA = (await gestorA.get('/api/materials')).body.materials[0];
  assert.equal((await gestorB.patch(`/api/materials/${matA.id}`, { quantity: 0 })).status, 404);
  assert.equal((await gestorB.del(`/api/materials/${matA.id}`)).status, 404);
  const anoA = (await gestorA.get('/api/anomalies')).body.anomalies[0];
  assert.equal((await gestorB.post(`/api/anomalies/${anoA.id}/accept`)).status, 404);
  const userA = (await gestorA.get('/api/users')).body.users[0];
  assert.equal((await gestorB.patch(`/api/users/${userA.id}`, { active: false })).status, 404);
  // mesmo código de material em outra empresa é permitido
  const sameCode = await gestorB.post('/api/materials', { code: matA.code, name: 'Da empresa B' });
  assert.equal(sameCode.status, 201);
  // seed de B não interfere em A
  assert.equal((await gestorB.post('/api/seed')).body.seeded, true);
  assert.equal((await gestorA.get('/api/materials')).body.materials.length, 12);
});
