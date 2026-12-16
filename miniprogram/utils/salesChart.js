const { formatMoney, formatTime } = require('./util');

function group(value) {
  const parts = value.split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return parts.join('.');
}

// 按分计算等距刻度，最后才转换为元。没有销售的日期保留空柱。
function salesChart(days, byDay = {}, title = '近7天销售额', monthly = false) {
  const amounts = days.map(day => byDay[day.label] || 0);
  const max = Math.max(...amounts);
  const raw = max > 0 ? max / 4 : 100;
  const scale = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = Math.ceil(raw / scale) * scale;
  const ceiling = Math.max(1, Math.round(step)) * 4;
  const label = fen => formatMoney(fen).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
  const axis = [0, 1, 2, 3, 4].map(i => label(ceiling * i / 4));
  const bars = days.map((day, i) => {
    const today = i === days.length - 1;
    const value = label(amounts[i]);
    // 超长金额的小数部分另起一行，避免相邻日期的标签重叠。
    const display = value.length <= 4 ? group(value) : value;
    const lines = display.length > 7 ? display.replace('.', '\n.') : display;
    const digits = lines.split('\n')[0].length;
    return {
      date: day.date || (today ? '今天' : formatTime(day.ts, 'MM/DD')),
      today,
      value: display,
      displayText: lines,
      height: Number((amounts[i] / ceiling * 100).toFixed(4)),
      fontSize: Math.min(26, Math.floor(134 / digits))
    };
  });
  const longestTick = Math.max(...axis.map(t => t.length));
  const scroll = bars.length > (monthly ? 5 : 7);
  const width = scroll ? bars.length * (monthly ? 120 : 94) + 'rpx' : '100%';
  return {
    title, axis, bars, width, scroll,
    tickSize: Math.min(24, Math.floor(114 / longestTick))
  };
}

function rangeChart(startTs, endTs, byDay, title, rangeKey) {
  const periods = [];
  const end = new Date(endTs);
  if (startTs) {
    const date = new Date(startTs);
    while (date <= end) {
      periods.push({ ts: date.getTime(), label: formatTime(date, 'YYYY-MM-DD') });
      date.setDate(date.getDate() + 1);
    }
    if (rangeKey !== '30d') return salesChart(periods, byDay, title);

    // 按自然日连续分组，跨月、跨年不重置，没有销售的日期也占一天。
    const groups = [];
    const totals = {};
    for (let i = 0; i < periods.length; i += 5) {
      const days = periods.slice(i, i + 5);
      const label = days[0].label;
      const startDate = formatTime(days[0].ts, 'MM/DD');
      const endDate = formatTime(days[days.length - 1].ts, 'MM/DD');
      groups.push({ label, date: startDate + '\n~' + endDate });
      totals[label] = days.reduce((sum, day) => sum + (byDay[day.label] || 0), 0);
    }
    return salesChart(groups, totals, title);
  }
  const months = {};
  for (const day of Object.keys(byDay)) {
    const key = day.slice(0, 7);
    months[key] = (months[key] || 0) + byDay[day];
  }
  const first = Object.keys(months).sort()[0] || formatTime(end, 'YYYY-MM');
  const [year, month] = first.split('-').map(Number);
  const date = new Date(year, month - 1, 1);
  while (date <= end) {
    const label = formatTime(date, 'YYYY-MM');
    periods.push({ label, date: label.replace('-', '/') });
    date.setMonth(date.getMonth() + 1);
  }
  return salesChart(periods, months, title, true);
}

module.exports = { salesChart, rangeChart, group };
