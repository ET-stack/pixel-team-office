<script setup>
// 像素小宠物：根据角色 sprite 配置生成一个 16x16 像素风的小人（帽子/发型/衣服/配饰）
// 选了「日常座驾」时，画面自动扩展为 27x16 的像素小场景：像素小车 + 小宠物并排，支持自行车 / 电动车 / 汽车
import { computed } from 'vue';

const props = defineProps({
  agent: { type: Object, required: true },
  state: { type: String, default: 'idle' }, // idle | thinking | working | speaking
  size: { type: Number, default: 96 },
});

const s = computed(() => props.agent.sprite || {});
const hair = computed(() => s.value.hair || '#4b3621');
const skin = computed(() => s.value.skin || '#ffe0c4');
const outfit = computed(() => s.value.outfit || props.agent.color || '#6366f1');
const accent = computed(() => s.value.accent || '#ffffff');
const hat = computed(() => s.value.hat || 'none');
const eye = '#1f2937';

// 座驾类型：bike（自行车）/ ebike（电动车）/ car（汽车）
const vehicleType = computed(() => {
  const v = String(props.agent?.vehicle || '').trim();
  if (!v) return '';
  if (/自行车|单车|bike|bicycle/i.test(v)) return 'bike';
  if (/电动|电瓶|小电驴|摩托|scooter|moped|ebike/i.test(v)) return 'ebike';
  return 'car';
});
const hasVehicle = computed(() => !!vehicleType.value);
const offsetX = computed(() => (hasVehicle.value ? 11 : 0));
const viewBox = computed(() => (hasVehicle.value ? '0 0 27 16' : '0 0 16 16'));

// 角色本体像素（坐标 0-15）
const charPixels = computed(() => {
  const out = [];
  const add = (x, y, w, h, c) => { for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) out.push([x + i, y + j, c]); };
  // 身体（连衣裙 / 上衣）
  add(4, 10, 8, 5, outfit.value);
  add(4, 10, 8, 1, accent.value);            // 领口
  add(7, 11, 2, 2, accent.value);            // 胸前装饰
  // 手臂
  add(2, 11, 2, 3, outfit.value);
  add(12, 11, 2, 3, outfit.value);
  add(2, 14, 2, 1, skin.value);
  add(12, 14, 2, 1, skin.value);
  // 腿
  add(5, 15, 2, 1, '#374151');
  add(9, 15, 2, 1, '#374151');
  // 头
  add(3, 2, 10, 8, skin.value);
  // 耳朵
  add(2, 6, 1, 2, skin.value);
  add(13, 6, 1, 2, skin.value);
  // 头发
  if (hat.value !== 'helmet' && hat.value !== 'beret') {
    add(3, 1, 10, 2, hair.value);
    add(2, 2, 1, 3, hair.value);
    add(13, 2, 1, 3, hair.value);
    add(3, 3, 2, 1, hair.value);            // 刘海
    add(11, 3, 2, 1, hair.value);
  }
  // 腮红
  add(4, 7, 1, 1, '#ffb4a8');
  add(11, 7, 1, 1, '#ffb4a8');
  // 配饰
  switch (hat.value) {
    case 'glasses':
      add(4, 5, 3, 1, '#111827'); add(9, 5, 3, 1, '#111827'); add(7, 5, 2, 1, '#111827'); break;
    case 'helmet':
      add(2, 0, 12, 3, accent.value); add(2, 2, 12, 1, '#b91c1c'); add(6, 0, 4, 1, '#fff'); break;
    case 'beret':
      add(3, 0, 10, 2, '#ec4899'); add(10, 0, 2, 1, '#be185d'); add(2, 2, 12, 2, hair.value); break;
    case 'headphones':
      add(2, 1, 1, 5, '#ef4444'); add(13, 1, 1, 5, '#ef4444'); add(4, 0, 8, 1, '#ef4444');
      add(2, 6, 2, 2, '#ef4444'); add(12, 6, 2, 2, '#ef4444'); break;
    case 'magnifier':
      add(12, 1, 4, 4, '#a78bfa'); add(13, 2, 2, 2, '#ede9fe'); add(14, 5, 1, 2, '#6d28d9'); break;
  }
  return out;
});

// 像素座驾（局部坐标 x 0-12，地面 y=15）
const vehiclePixels = computed(() => {
  const type = vehicleType.value;
  if (!type) return [];
  const out = [];
  const C = {
    tire: '#1f2937', hub: '#cbd5e1', steel: '#64748b', dark: '#374151',
    bike: '#14b8a6', bikeDark: '#0f766e', seat: '#78350f',
    ebike: '#f59e0b', ebikeLight: '#fcd34d', ebikeDark: '#b45309',
    car: '#60a5fa', carLight: '#93c5fd', carDark: '#2563eb',
    glass: '#dbeafe', shine: '#f8fafc', lamp: '#fde047', tail: '#ef4444', basket: '#d6a45c',
  };
  const add = (x, y, w, h, c) => { for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) out.push([x + i, y + j, c]); };
  const px = (x, y, c) => out.push([x, y, c]);
  const line = (x1, y1, x2, y2, c) => {
    const dx = Math.abs(x2 - x1), dy = Math.abs(y2 - y1);
    const sx = x1 < x2 ? 1 : -1, sy = y1 < y2 ? 1 : -1;
    let err = dx - dy, x = x1, y = y1;
    for (let guard = 0; guard < 64; guard++) {
      px(x, y, c);
      if (x === x2 && y === y2) break;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x += sx; }
      if (e2 < dx) { err += dx; y += sy; }
    }
  };
  // 5x5 像素圆轮，底部压在地面 y=15
  const wheel = (cx, cy) => {
    const pts = [[0, -2], [-1, -1], [0, -1], [1, -1], [-2, 0], [-1, 0], [1, 0], [2, 0], [-1, 1], [0, 1], [1, 1], [0, 2]];
    for (const [dx, dy] of pts) px(cx + dx, cy + dy, C.tire);
    px(cx, cy, C.hub);
  };

  if (type === 'bike') {
    // 自行车：两个圆轮 + 青色车架 + 小车篮
    line(3, 13, 5, 8, C.bike);      // 后上叉
    line(3, 13, 6, 12, C.bike);     // 后下叉
    line(6, 12, 5, 8, C.bike);      // 立管
    line(5, 8, 9, 8, C.bike);       // 上管
    line(6, 12, 9, 9, C.bikeDark);  // 下管
    line(9, 8, 9, 10, C.bikeDark);  // 头管
    line(9, 10, 9, 13, C.steel);    // 前叉
    add(8, 6, 3, 1, C.tire);        // 车把
    px(9, 7, C.tire);               // 把立
    add(4, 7, 3, 1, C.seat);        // 车座
    add(10, 8, 2, 2, C.basket);     // 小车篮
    px(10, 8, '#a9743a'); px(11, 9, '#a9743a');
    px(6, 12, C.tire);              // 中轴
    wheel(3, 13);
    wheel(9, 13);
  } else if (type === 'ebike') {
    // 小电驴：后车身 + 坐垫 + 踏板 + 前挡板 + 车把
    add(3, 9, 5, 3, C.ebike);       // 后车身
    add(3, 8, 4, 1, C.ebike);       // 车身上沿
    add(4, 9, 4, 1, C.ebikeLight);  // 高光
    add(3, 7, 4, 1, C.seat);        // 坐垫
    add(2, 7, 1, 2, C.ebikeDark);   // 尾箱/靠背
    px(3, 10, C.tail);              // 尾灯
    add(5, 12, 4, 1, C.dark);       // 踏板
    add(9, 8, 2, 4, C.ebike);       // 前挡板
    add(9, 8, 2, 1, C.ebikeLight);
    add(8, 11, 2, 1, C.ebikeDark);  // 挡板下沿
    add(8, 6, 4, 1, C.tire);        // 车把
    px(12, 7, C.steel);             // 后视镜
    px(10, 9, C.lamp);              // 车灯
    line(10, 12, 10, 13, C.steel);  // 前叉
    wheel(2, 13);
    wheel(10, 13);
  } else {
    // 小汽车：圆润车顶 + 蓝色车身 + 车窗 + 车轮
    add(4, 4, 5, 1, C.car);         // 车顶
    add(3, 5, 7, 1, C.car);
    add(2, 6, 9, 1, C.car);
    add(2, 7, 1, 2, C.car);         // 左车柱
    add(10, 7, 1, 2, C.car);        // 右车柱
    add(6, 7, 1, 2, C.car);         // 中间车柱
    add(3, 7, 3, 2, C.glass);       // 左车窗
    add(7, 7, 3, 2, C.glass);       // 右车窗
    px(3, 7, C.shine); px(7, 7, C.shine);
    add(1, 9, 11, 1, C.car);        // 车身上沿
    add(0, 10, 13, 3, C.car);       // 车身
    add(1, 10, 11, 1, C.carLight);  // 车身高光
    px(0, 11, C.lamp); px(12, 11, C.tail); // 车头灯 / 尾灯
    px(6, 11, C.carDark);           // 门把手
    add(4, 12, 5, 1, C.carDark);    // 裙边
    wheel(3, 13);
    wheel(9, 13);
  }
  return out;
});

// 整幅场景像素：座驾在左，角色在右
const pixels = computed(() => {
  const ox = offsetX.value;
  const shifted = charPixels.value.map(p => [p[0] + ox, p[1], p[2]]);
  return [...vehiclePixels.value, ...shifted];
});

const mouth = computed(() => {
  if (props.state === 'speaking' || props.state === 'thinking' || props.state === 'working') return [7, 8, 2, 1, '#c2410c'];
  return [6, 8, 4, 1, '#d97706'];
});
const eyes = computed(() => {
  if (props.state === 'thinking') return [[5, 6, 1, 1, eye], [10, 6, 1, 1, eye], [5, 5, 1, 1, eye], [10, 5, 1, 1, eye]]; // 抬眼思考
  if (props.state === 'working') return [[5, 6, 1, 2, eye], [10, 6, 1, 2, eye]];
  return [[5, 6, 2, 1, eye], [9, 6, 2, 1, eye]];
});

const boxWidth = computed(() => Math.round(props.size * (hasVehicle.value ? 27 / 16 : 1)));
</script>

<template>
  <div class="sprite" :class="['st-' + state, { 'has-veh': hasVehicle }]" :style="{ width: boxWidth + 'px', height: size + 'px', '--c': agent.color }">
    <svg :viewBox="viewBox" :width="boxWidth" :height="size" shape-rendering="crispEdges" class="pet-svg">
      <rect x="0" y="0" :width="hasVehicle ? 27 : 16" height="16" fill="none" />
      <rect v-for="(p, i) in pixels" :key="i" :x="p[0]" :y="p[1]" width="1" height="1" :fill="p[2]" />
      <rect v-for="(e, i) in eyes" :key="'e' + i" :x="e[0] + offsetX" :y="e[1]" :width="e[2]" :height="e[3]" :fill="e[4]" />
      <rect :x="mouth[0] + offsetX" :y="mouth[1]" :width="mouth[2]" :height="mouth[3]" :fill="mouth[4]" />
    </svg>
    <div class="shadow" :class="{ wide: hasVehicle }" />
    <div v-if="state === 'thinking'" class="bubble think">💭<span>.</span><span>.</span><span>.</span></div>
    <div v-else-if="state === 'working'" class="bubble think">🔧</div>
    <div v-else-if="state === 'speaking'" class="bubble think speak">♪</div>
  </div>
</template>

<style scoped>
.sprite { position: relative; display: inline-flex; align-items: flex-end; justify-content: center; image-rendering: pixelated; }
.pet-svg { position: relative; z-index: 1; filter: drop-shadow(0 2px 0 rgba(0,0,0,.08)); }
.shadow { position: absolute; bottom: 2px; left: 20%; right: 20%; height: 8px; border-radius: 50%; background: rgba(0,0,0,.15); z-index: 0; }
.shadow.wide { left: 8%; right: 8%; }
.st-idle .pet-svg { animation: breathe 2.4s ease-in-out infinite; }
.st-thinking .pet-svg, .st-working .pet-svg { animation: bounce 0.8s ease-in-out infinite; }
.st-speaking .pet-svg { animation: talk 0.35s ease-in-out infinite; }
@keyframes breathe { 0%,100% { transform: translateY(0) scaleY(1); } 50% { transform: translateY(-2px) scaleY(1.02); } }
@keyframes bounce { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-5px); } }
@keyframes talk { 0%,100% { transform: rotate(-2deg); } 50% { transform: rotate(2deg); } }
.bubble { position: absolute; top: -8px; right: -4px; font-size: 14px; background: #fff; border-radius: 12px; padding: 2px 6px; box-shadow: 0 2px 6px rgba(0,0,0,.15); z-index: 2; white-space: nowrap; }
.bubble.think span { animation: dots 1.2s infinite; }
.bubble.think span:nth-child(2) { animation-delay: .2s; }
.bubble.think span:nth-child(3) { animation-delay: .4s; }
@keyframes dots { 0%,100% { opacity: .2; } 50% { opacity: 1; } }
</style>