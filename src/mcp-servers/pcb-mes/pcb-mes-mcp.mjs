// 线路板智造 MES · MCP stdio 服务器（演示数据）
// 协议：JSON-RPC 2.0 换行分隔（initialize / notifications/initialized / tools/list / tools/call）
// 启动：node pcb-mes-mcp.mjs  （由 pixel-team-office 后端在角色启用 board MCP 时自动拉起）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let DB = JSON.parse(fs.readFileSync(path.join(__dirname, 'pcb-mes.json'), 'utf8'));
const TODAY = DB.date; // 2026-12-22

const TOOLS = [
  {
    name: 'board_orders',
    description: '查询 PCB 生产订单。可按客户、料号、状态、加急程度过滤，按交期排序',
    inputSchema: { type: 'object', properties: {
      customer: { type: 'string', description: '客户名（模糊匹配）' },
      status: { type: 'string', description: '状态：待排产 / 生产中 / 待检验 / 已完成' },
      urgency: { type: 'string', description: '加急程度：正常 / 加急 / 特急' },
      only_open: { type: 'boolean', description: '只看未完成订单（默认 true）' },
      limit: { type: 'number', description: '最多返回条数，默认 20' },
    } },
    run: ({ customer, status, urgency, only_open = true, limit = 20 } = {}) => {
      let rows = DB.orders.slice();
      if (only_open) rows = rows.filter(o => o.status !== '已完成');
      if (customer) rows = rows.filter(o => o.customer.includes(customer));
      if (status) rows = rows.filter(o => o.status === status);
      if (urgency) rows = rows.filter(o => o.urgency === urgency);
      rows.sort((a, b) => a.due_date.localeCompare(b.due_date));
      return { total: rows.length, orders: rows.slice(0, limit) };
    },
  },
  {
    name: 'board_capacity',
    description: '查询各工序的标准产能：设备台数、班次时长、稼动率、良率、日产能（片/天）与当前负荷提示',
    inputSchema: { type: 'object', properties: {} },
    run: () => ({
      note: '瓶颈提示：利用率 ≥0.90 的工序视为瓶颈',
      rows: DB.capacities.map(c => ({
        stage: c.stage, machines: c.machines, shift_hours: c.shift_hours, utilization: c.utilization,
        yield_rate: c.yield_rate, daily_quota_board: c.daily_quota_board,
        bottleneck: c.utilization >= 0.9 ? '是' : '否',
      })),
    }),
  },
  {
    name: 'board_wip',
    description: '查询在制品（WIP）：按工序汇总等待批次数、数量、平均等待小时；可指定工序查看明细',
    inputSchema: { type: 'object', properties: {
      stage: { type: 'string', description: '指定工序（可选），如 压合 / 钻孔 / 电测' },
    } },
    run: ({ stage } = {}) => {
      let rows = DB.wip;
      if (stage) rows = rows.filter(w => w.stage === stage);
      const agg = {};
      for (const w of rows) {
        const a = agg[w.stage] || (agg[w.stage] = { stage: w.stage, lots: 0, qty: 0, wait_hours_sum: 0, max_wait_hours: 0 });
        a.lots += 1; a.qty += w.qty; a.wait_hours_sum += w.wait_hours; a.max_wait_hours = Math.max(a.max_wait_hours, w.wait_hours);
      }
      const summary = Object.values(agg).map(a => ({ stage: a.stage, lots: a.lots, qty: a.qty, avg_wait_hours: +(a.wait_hours_sum / a.lots).toFixed(1), max_wait_hours: a.max_wait_hours }));
      return { summary: summary.sort((x, y) => y.avg_wait_hours - x.avg_wait_hours), lots: rows.slice(0, 40) };
    },
  },
  {
    name: 'board_materials',
    description: '查询原材料库存、安全库存、在途、提前期与单价，并标出低于安全库存的物料',
    inputSchema: { type: 'object', properties: {
      low_only: { type: 'boolean', description: '只看低于安全库存的物料' },
    } },
    run: ({ low_only = false } = {}) => {
      let rows = DB.materials.map(m => ({ ...m, below_safety: m.stock < m.safety_stock }));
      if (low_only) rows = rows.filter(m => m.below_safety);
      return { rows };
    },
  },
  {
    name: 'board_equipment',
    description: '查询设备状态（运行 / 待保养 / 维修中 / 停机）、OEE、上次与下次保养日期',
    inputSchema: { type: 'object', properties: {
      status: { type: 'string', description: '按状态过滤（可选）：运行 / 待保养 / 维修中 / 停机' },
      stage: { type: 'string', description: '按工序过滤（可选）' },
    } },
    run: ({ status, stage } = {}) => {
      let rows = DB.equipment.map(e => ({ ...e, oee_pct: Math.round(e.oee * 100) + '%', days_to_maintenance: Math.round((Date.parse(e.next_maint) - Date.parse(TODAY)) / 86400000) }));
      if (status) rows = rows.filter(e => e.status === status);
      if (stage) rows = rows.filter(e => e.stage === stage);
      return rows;
    },
  },
  {
    name: 'board_kpi',
    description: '查询工厂当日 KPI：OEE、良率、准时交付率 OTD、报废率、在制订单数',
    inputSchema: { type: 'object', properties: {} },
    run: () => ({ date: TODAY, ...DB.kpi }),
  },
  {
    name: 'board_express_impact',
    description: '评估一张急单/插单的影响：按产能（考虑瓶颈与利用率）估算各工序排队天数，给出最早可交付日与风险',
    inputSchema: { type: 'object', properties: {
      layers: { type: 'number', description: '层数 2-12' },
      qty: { type: 'number', description: '数量（片）' },
      due_date: { type: 'string', description: '客户要求交期 YYYY-MM-DD（可选）' },
    }, required: ['layers', 'qty'] },
    run: ({ layers, qty, due_date } = {}) => {
      const l = Number(layers) || 2, q = Number(qty) || 0;
      if (q <= 0) return { error: 'qty 必须大于 0' };
      // 简化模型：层数决定经过的工序；每站用时 = 数量 × 单板工时系数 / 日产能；排队加成与利用率相关
      const flow = l >= 6 ? ['开料', '内层', '压合', '钻孔', '沉铜电镀', '外层', '阻焊', '表面处理', '成型', '电测', '终检包装']
        : l >= 3 ? ['开料', '钻孔', '沉铜电镀', '外层', '阻焊', '表面处理', '成型', '电测', '终检包装']
          : ['开料', '钻孔', '外层', '阻焊', '表面处理', '成型', '电测', '终检包装'];
      const per_board_hours = l >= 10 ? 1.35 : l >= 6 ? 1.0 : 0.6;
      const flowRows = []; let total = 0; let bottleneck = { stage: '', days: 0 };
      for (const st of flow) {
        const c = DB.capacities.find(x => x.stage === st);
        if (!c) continue;
        const effQuota = c.daily_quota_board * c.utilization * c.yield_rate;   // 实际可承接产能
        const workDays = (q * per_board_hours) / Math.max(1, effQuota);            // 工时折算
        const queueDays = Math.round((0.5 + c.utilization) * 10) / 10;          // 排队系数：利用率越高排队越长
        const days = Math.max(0.2, workDays) + queueDays;
        total += days;
        if (days > bottleneck.days) bottleneck = { stage: st, days: +days.toFixed(1) };
        flowRows.push({ stage: st, queue_days: queueDays, work_days: +Math.max(0.2, workDays).toFixed(1), stage_days: +days.toFixed(1), bottleneck: c.utilization >= 0.9 });
      }
      const earliest = addDays(TODAY, Math.ceil(total));
      const feasible = due_date ? earliest <= due_date : null;
      return {
        layers: l, qty: q, per_board_hours, total_days: +total.toFixed(1), bottleneck,
        earliest_delivery: earliest, due_date: due_date || null, feasible,
        suggestion: feasible === false ? '建议：与客户协商交期；或将部分数量拆成小批先行（加急报价另议）' : '按产能估算可满足交期',
        flow: flowRows,
      };
    },
  },
];

function addDays(ymd, n) {
  const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 让模型调用一次工具即可把多条订单的插单影响一起算出来（无副作用） */
const TOOL_MAP = Object.fromEntries(TOOLS.map(t => [t.name, t]));

function reply(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n'); }
function replyErr(id, code, message) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n'); }

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  line = line.trim(); if (!line) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    return reply(msg.id, { protocolVersion: '2024-11-05', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'pcb-mes-mock', version: '0.1.0' } });
  }
  if (msg.method === 'notifications/initialized') return;
  if (msg.method === 'tools/list') {
    return reply(msg.id, { tools: TOOLS.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
  }
  if (msg.method === 'tools/call') {
    const { name, arguments: args } = msg.params || {};
    const t = TOOL_MAP[name];
    if (!t) return reply(msg.id, { content: [{ type: 'text', text: '未知工具：' + name }], isError: true });
    try {
      const out = t.run(args || {});
      return reply(msg.id, { content: [{ type: 'text', text: JSON.stringify(out, null, 1) }] });
    } catch (e) { return reply(msg.id, { content: [{ type: 'text', text: '工具错误：' + e.message }], isError: true }); }
  }
  if (msg.id !== undefined) replyErr(msg.id, -32601, 'Method not found: ' + msg.method);
});
