import React, {useEffect, useMemo, useRef, useState} from 'react';
import {api, money} from './client.js';

const RANGES = [[7, '7 days'], [30, '30 days'], [90, '90 days'], [365, '12 months']];
const CATEGORY = {plants: 'Aquatic plants', shrimp: 'Shrimp & friends', essentials: 'Essentials', other: 'Other'};
const compact = cents => new Intl.NumberFormat('en-CA', {style: 'currency', currency: 'CAD', notation: cents >= 1e6 ? 'compact' : 'standard', maximumFractionDigits: cents >= 1e6 ? 1 : 0}).format(cents / 100);
const day = (iso, opts = {month: 'short', day: 'numeric'}) => new Date(iso + 'T12:00:00').toLocaleDateString('en-CA', opts);
const pct = v => v == null ? '—' : (v * 100).toFixed(v >= 0.995 || v === 0 ? 0 : 1) + '%';

function Delta({now, before, kind = 'number'}) {
  if (before == null || now == null) return <span className="kpi-delta muted">No comparison</span>;
  if (kind === 'rate') {
    const diff = Math.round((now - before) * 1000) / 10;
    if (!diff) return <span className="kpi-delta muted">No change vs previous</span>;
    return <span className={'kpi-delta ' + (diff > 0 ? 'up' : 'down')}><span aria-hidden="true">{diff > 0 ? '▲' : '▼'}</span> {Math.abs(diff)} pts vs previous</span>;
  }
  if (!before) return <span className="kpi-delta muted">{now ? 'New this period' : 'No sales yet'}</span>;
  const change = (now - before) / before;
  if (Math.abs(change) < 0.005) return <span className="kpi-delta muted">No change vs previous</span>;
  return <span className={'kpi-delta ' + (change > 0 ? 'up' : 'down')}><span aria-hidden="true">{change > 0 ? '▲' : '▼'}</span> {Math.abs(change * 100).toFixed(0)}% vs previous</span>;
}

function Kpi({label, value, children, hint}) {
  return <div className="kpi"><span className="kpi-label">{label}</span><strong>{value}</strong>{children}{hint && <small>{hint}</small>}</div>;
}

/** Revenue over time: single-series area + 2px line, recessive grid, crosshair tooltip. */
function RevenueChart({series, bucketDays}) {
  const box = useRef(null), [width, setWidth] = useState(720), [hover, setHover] = useState(null);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, e.contentRect.width)));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  const H = 240, M = {top: 16, right: 12, bottom: 28, left: 56};
  const w = width - M.left - M.right, h = H - M.top - M.bottom;
  const max = Math.max(...series.map(d => d.revenue_cents), 0);
  const niceMax = max ? niceCeil(max) : 10000;
  const x = i => M.left + (series.length < 2 ? w / 2 : (i / (series.length - 1)) * w);
  const y = v => M.top + h - (v / niceMax) * h;
  const line = series.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d.revenue_cents).toFixed(1)}`).join('');
  const area = `${line}L${x(series.length - 1)},${y(0)}L${x(0)},${y(0)}Z`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(t => t * niceMax);
  const labelEvery = Math.ceil(series.length / Math.max(2, Math.floor(w / 90)));
  const move = e => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left - M.left) / w) * (series.length - 1));
    setHover(Math.min(series.length - 1, Math.max(0, i)));
  };
  const d = hover != null ? series[hover] : null;
  return <div className="viz-chart" ref={box}>
    <svg width={width} height={H} role="img" aria-label={`Revenue by ${bucketDays === 1 ? 'day' : 'week'}, peak ${compact(max)}`}
      onMouseMove={move} onMouseLeave={() => setHover(null)}>
      {ticks.map(t => <g key={t}><line className="viz-grid" x1={M.left} x2={M.left + w} y1={y(t)} y2={y(t)}/><text className="viz-axis" x={M.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{compact(t)}</text></g>)}
      <path className="viz-area" d={area}/>
      <path className="viz-line" d={line}/>
      {series.map((s, i) => i % labelEvery === 0 && <text key={s.date} className="viz-axis" x={x(i)} y={H - 8} textAnchor="middle">{day(s.date)}</text>)}
      {d && <g><line className="viz-crosshair" x1={x(hover)} x2={x(hover)} y1={M.top} y2={M.top + h}/><circle className="viz-dot" cx={x(hover)} cy={y(d.revenue_cents)} r="5"/></g>}
      <rect x={M.left} y={M.top} width={w} height={h} fill="transparent"/>
    </svg>
    {d && <div className="viz-tooltip" style={{left: Math.min(x(hover) + 12, width - 170), top: 8}}>
      <b>{bucketDays === 1 ? day(d.date, {weekday: 'short', month: 'short', day: 'numeric'}) : 'Week of ' + day(d.date)}</b>
      <span>{money(d.revenue_cents)}</span><span>{d.orders} order{d.orders === 1 ? '' : 's'}</span>
    </div>}
  </div>;
}

function niceCeil(v) {
  const p = 10 ** Math.floor(Math.log10(v)), n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

/** Horizontal bars, one hue, value labels at bar ends, per-bar hover tooltip. */
function Bars({rows, label}) {
  const [hover, setHover] = useState(null);
  const max = Math.max(...rows.map(r => r.revenue_cents), 1);
  return <div className="viz-bars" role="list" aria-label={label}>
    {rows.map((r, i) => <div className={'viz-bar-row' + (hover === i ? ' hover' : '')} role="listitem" key={r.key} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
      title={`${r.name}: ${money(r.revenue_cents)} · ${r.units} unit${r.units === 1 ? '' : 's'}`}>
      <span className="viz-bar-name">{r.name}</span>
      <span className="viz-bar-track"><span className="viz-bar" style={{width: Math.max(1.5, (r.revenue_cents / max) * 100) + '%'}}/></span>
      <span className="viz-bar-value">{compact(r.revenue_cents)}{hover === i && <small> · {r.units} units</small>}</span>
    </div>)}
  </div>;
}

function DataTable({caption, columns, rows}) {
  return <table className="viz-table"><caption>{caption}</caption><thead><tr>{columns.map(c => <th key={c} scope="col">{c}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{v}</td>)}</tr>)}</tbody></table>;
}

export default function Dashboard({openOrders, openProduct}) {
  const [days, setDays] = useState(30), [data, setData] = useState(null), [error, setError] = useState(''), [table, setTable] = useState(false), [loading, setLoading] = useState(true);
  const load = (d = days) => { setLoading(true); setError(''); api('/seller/stats?days=' + d).then(setData).catch(e => setError(e.message)).finally(() => setLoading(false)); };
  useEffect(() => { load(days); }, [days]);
  const c = data?.current, p = data?.previous;
  const rangeLabel = RANGES.find(([d]) => d === days)[1];
  const products = useMemo(() => (data?.top_products || []).map(r => ({...r, key: r.id})), [data]);
  const categories = useMemo(() => (data?.categories || []).map(r => ({...r, key: r.category, name: CATEGORY[r.category] || r.category})), [data]);

  return <section className="seller-dashboard viz-root">
    <div className="seller-heading"><div><p className="eyebrow">HOW THE LITTLE WORLD IS GROWING.</p><h1>Sales dashboard.</h1><p>Paid orders only, in your store’s timezone{data ? ` (${data.timezone.replace('_', ' ')})` : ''}. All amounts in CAD.</p></div></div>
    <div className="viz-filters" role="group" aria-label="Date range">
      {RANGES.map(([d, l]) => <button key={d} className={d === days ? 'active' : ''} aria-pressed={d === days} onClick={() => setDays(d)}>{l}</button>)}
      <button className="viz-refresh" onClick={() => load()} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
      <label className="viz-table-toggle"><input type="checkbox" checked={table} onChange={e => setTable(e.target.checked)}/> Show as tables</label>
    </div>
    {error && <div className="seller-error" role="alert">{error} <button onClick={() => load()}>Try again</button></div>}
    {!data ? !error && <p className="seller-empty" role="status">Loading your numbers…</p> : <>
      <div className="kpi-grid">
        <Kpi label="Revenue" value={money(c.revenue_cents)}><Delta now={c.revenue_cents} before={p.revenue_cents}/></Kpi>
        <Kpi label="Orders" value={c.orders}><Delta now={c.orders} before={p.orders}/></Kpi>
        <Kpi label="Average order" value={money(c.average_order_cents)}><Delta now={c.average_order_cents} before={p.average_order_cents}/></Kpi>
        <Kpi label="Units sold" value={c.units}><Delta now={c.units} before={p.units}/></Kpi>
        <Kpi label="Customers" value={c.customers}><Delta now={c.customers} before={p.customers}/></Kpi>
        <Kpi label="Checkout completion" value={pct(c.checkout_completion)} hint="Paid orders out of checkouts started"><Delta now={c.checkout_completion} before={p.checkout_completion} kind="rate"/></Kpi>
      </div>
      <div className="dash-alerts">
        <button className={'dash-alert' + (data.to_ship.orders ? ' attention' : '')} onClick={openOrders}>
          <span className="dash-alert-icon" aria-hidden="true">{data.to_ship.orders ? '!' : '✓'}</span>
          <span><b>{data.to_ship.orders ? `${data.to_ship.orders} order${data.to_ship.orders === 1 ? '' : 's'} to ship` : 'All orders shipped'}</b>
            <small>{data.to_ship.oldest_paid_at ? 'Oldest paid ' + new Date(data.to_ship.oldest_paid_at).toLocaleDateString('en-CA', {month: 'short', day: 'numeric'}) + ' · View orders ↗' : 'Nothing waiting'}</small></span>
        </button>
        <div className={'dash-alert' + (data.low_stock.length ? ' attention' : '')}>
          <span className="dash-alert-icon" aria-hidden="true">{data.low_stock.length ? '!' : '✓'}</span>
          <span><b>{data.low_stock.length ? `${data.low_stock.length} product${data.low_stock.length === 1 ? '' : 's'} low on stock` : 'Stock levels look healthy'}</b>
            <small>{data.low_stock.length ? data.low_stock.map((s, i) => <React.Fragment key={s.id}>{i ? ', ' : ''}<a href="#seller" onClick={e => { e.preventDefault(); openProduct(s.id); }}>{s.name} ({s.stock})</a></React.Fragment>) : 'Tracked products with 5 or fewer left appear here'}</small></span>
        </div>
      </div>
      <div className="dash-panel">
        <div className="dash-panel-head"><h2>Revenue over time</h2><span>{rangeLabel} · {money(c.revenue_cents)} total</span></div>
        {table ? <DataTable caption={`Revenue by ${data.bucket_days === 1 ? 'day' : 'week'}`} columns={[data.bucket_days === 1 ? 'Day' : 'Week of', 'Revenue', 'Orders']}
            rows={data.series.map(s => [day(s.date, {year: 'numeric', month: 'short', day: 'numeric'}), money(s.revenue_cents), s.orders])}/>
          : c.orders ? <RevenueChart series={data.series} bucketDays={data.bucket_days}/> : <p className="seller-empty">No paid orders in the last {rangeLabel}. Sales will chart here as they come in.</p>}
      </div>
      <div className="dash-two">
        <div className="dash-panel">
          <div className="dash-panel-head"><h2>Top products</h2><span>by revenue</span></div>
          {!products.length ? <p className="seller-empty">No product sales yet.</p> : table
            ? <DataTable caption="Top products by revenue" columns={['Product', 'Revenue', 'Units']} rows={products.map(r => [r.name, money(r.revenue_cents), r.units])}/>
            : <Bars rows={products} label="Top products by revenue"/>}
        </div>
        <div className="dash-panel">
          <div className="dash-panel-head"><h2>Sales by collection</h2><span>by revenue</span></div>
          {!categories.length ? <p className="seller-empty">No collection sales yet.</p> : table
            ? <DataTable caption="Sales by collection" columns={['Collection', 'Revenue', 'Units']} rows={categories.map(r => [r.name, money(r.revenue_cents), r.units])}/>
            : <Bars rows={categories} label="Sales by collection"/>}
        </div>
      </div>
      <p className="seller-help">Revenue includes shipping and any tax collected by Stripe. Refunds are managed in your Stripe dashboard and are not deducted here.</p>
    </>}
  </section>;
}
