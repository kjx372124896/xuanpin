import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Alert, Button, Card, Checkbox, Drawer, Empty, Input, InputNumber, Pagination, Segmented, Select, Space, Spin, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { DownloadOutlined, ReloadOutlined, StarFilled, StarOutlined } from "@ant-design/icons";
import { isAxiosError } from "axios";
import ReactECharts from "echarts-for-react";
import { api, errorMessage } from "../api";
import { aggregateIndustryPoints, type DetailMetric } from "./industry-chart";
import type { IndustryDetail, IndustryItem, IndustryList, IndustryOptions } from "./industry-types";

const metricOptions = [{ label: "展现指数", value: "exposure" }, { label: "点击指数", value: "clicks" }];
const industryQueryKeys = new Set(["month", "lunarMonth", "level1", "level2", "keyword", "favorites", "exploding", "growthFilter", "minValue", "page", "pageSize", "sort", "order"]);
const detailMetrics = [...metricOptions, { label: "点击率", value: "clickRate" }, { label: "点击转化率", value: "conversionRate" }, { label: "竞争指数", value: "competition" }, { label: "市场平均出价", value: "bid" }];
const fmt = (v: number | null, digits = 0) => v === null ? "—" : v.toLocaleString("zh-CN", { maximumFractionDigits: digits });
const percent = (v: number | null) => v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;

function Sparkline({ trend }: { trend: IndustryItem["trend"] }) {
  const max = Math.max(1, ...trend.map(t => t.value ?? 0));
  const parts: string[][] = [[]];
  trend.forEach((t, i) => { if (t.value === null) parts.push([]); else parts.at(-1)!.push(`${4 + i / Math.max(1, trend.length - 1) * 124},${34 - t.value / max * 28}`); });
  return <svg width="132" height="38" viewBox="0 0 132 38" role="img" aria-label="历史各月日均指数趋势"><line x1="3" x2="129" y1="35" y2="35" stroke="#e5eaf3" />{parts.map((p, i) => <polyline key={i} points={p.join(" ")} fill="none" stroke="#315efb" strokeWidth="1.8" />)}</svg>;
}

function TrendChart({ id, initialMetric = "exposure", lunar = false }: { id: number; initialMetric?: string; lunar?: boolean }) {
  const [metric, setMetric] = useState<DetailMetric>(initialMetric as DetailMetric), [granularity, setGranularity] = useState(lunar ? "lunarMonth" : "day");
  const query = useQuery({ queryKey: ["industryDetail", id], queryFn: async () => (await api.get<IndustryDetail>(`/industry-trends/keywords/${id}`)).data, staleTime: 60_000 });
  const first = query.data;
  const values = aggregateIndustryPoints(first?.points ?? [], metric, granularity, first?.calendar);
  const calendar = new Map(first?.calendar.map(c => [c.date, c]));
  const dates = values.map(p => granularity === "day" ? `${p.date}\n${calendar.get(p.date)?.lunarDate ?? ""}` : p.date);
  const rate = metric === "clickRate" || metric === "conversionRate";
  const points = first?.points.filter(p => p[metric] !== null) ?? [];
  const peak = points.reduce<(typeof points)[number] | undefined>((best, p) => !best || p[metric]! > best[metric]! ? p : best, undefined);
  return <div className="industry-chart-stack">
    <Space wrap><Select aria-label="趋势指标" value={metric} options={detailMetrics} onChange={setMetric} style={{ width: 150 }} />
      <Segmented aria-label="趋势粒度" value={granularity} options={[{ label: "日", value: "day" }, { label: "周日均", value: "week" }, { label: "新历月日均", value: "month" }, { label: "农历月日均", value: "lunarMonth" }]} onChange={setGranularity} />
    </Space>
    {query.isError && <Alert type="error" title="趋势加载失败" description={errorMessage(query.error)} />}
    {query.isLoading ? <Spin /> : !dates.length ? <Empty description="暂无趋势数据" /> : <ReactECharts style={{ height: 350 }} option={{
      animation: false, tooltip: { trigger: "axis", valueFormatter: (v: number | null) => v === null ? "—" : rate ? `${(v * 100).toFixed(2)}%` : fmt(v, 2) },
      legend: { type: "scroll", bottom: 0 }, grid: { left: 65, right: 20, top: 25, bottom: 85 }, dataZoom: [{ type: "inside" }, { type: "slider", bottom: 32, height: 18 }],
      xAxis: { type: "category", data: dates }, yAxis: { type: "value", name: rate ? "%" : "日均值", axisLabel: { formatter: (v: number) => rate ? `${(v * 100).toFixed(1)}%` : fmt(v) } },
      series: [{ name: `${first?.keyword} · ${first?.categoryPath}`, type: "line", showSymbol: false, connectNulls: false, data: values.map(p => p.value) }],
    }} />}
    {first && <Typography.Text type="secondary">{first.categoryPath} · {first.points[0]?.date}～{first.points.at(-1)?.date} · 有效记录 {points.length} 天{peak ? ` · 峰值 ${rate ? `${(peak[metric]! * 100).toFixed(2)}%` : fmt(peak[metric], 2)}（${peak.date} / 农历${calendar.get(peak.date)?.lunarDate ?? "—"}）` : ""}</Typography.Text>}
    <Typography.Text type="secondary">周/月汇总为有效日值的算术平均；空值保留断点，0 参与计算。点击率和点击转化率沿用源表口径。</Typography.Text>
  </div>;
}

export function IndustryTrendsPage() {
  const navigate = useNavigate(), queryClient = useQueryClient();
  const [searchParams, setParams] = useSearchParams(), [detail, setDetail] = useState<IndustryItem | null>(null);
  const params = useMemo(() => new URLSearchParams([...searchParams].filter(([key]) => industryQueryKeys.has(key))), [searchParams]);
  useEffect(() => {
    const normalized = new URLSearchParams(params);
    if (normalized.has("lunarMonth")) normalized.delete("month");
    if (searchParams.toString() !== normalized.toString()) setParams(normalized, { replace: true });
  }, [searchParams, params, setParams]);
  const tableWrapperRef = useRef<HTMLDivElement>(null);
  const [tableScrollY, setTableScrollY] = useState(400);
  const [exporting, setExporting] = useState(false);
  const options = useQuery({ queryKey: ["industryOptions"], queryFn: async () => (await api.get<IndustryOptions>("/industry-trends/options")).data, staleTime: 60_000 });
  const lunarMonth = params.get("lunarMonth") || (!params.get("month") ? options.data?.defaultLunarMonth : "") || "";
  const month = lunarMonth ? "" : params.get("month") || options.data?.defaultMonth || "", metric = "exposure";
  const query = useMemo<Record<string, string>>(() => {
    const selected = Object.fromEntries(params);
    delete selected.month; delete selected.lunarMonth;
    return { ...selected, ...(lunarMonth ? { lunarMonth } : { month }), metric };
  }, [params, month, lunarMonth]);
  const update = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params); next.delete("page");
    for (const [key, value] of Object.entries(changes)) { if (value !== undefined && value !== "") next.set(key, value); else next.delete(key); }
    setParams(next);
  };
  const list = useQuery({ queryKey: ["industryKeywords", query], queryFn: async () => (await api.get<IndustryList>("/industry-trends/keywords", { params: query })).data, enabled: Boolean(month || lunarMonth), placeholderData: previous => previous });
  const periods = list.data?.periods;
  const page = Number(params.get("page") || 1), pageSize = Number(params.get("pageSize") || 50);
  useEffect(() => {
    const body = tableWrapperRef.current?.querySelector<HTMLElement>(".ant-table-body");
    if (body) body.scrollTop = 0;
  }, [query]);
  useEffect(() => {
    const container = tableWrapperRef.current;
    if (!container) return;
    const heading = container.closest(".industry-table-card")?.querySelector<HTMLElement>(".table-heading");
    const updateHeight = () => {
      const headerHeight = container.querySelector(".ant-table-thead")?.getBoundingClientRect().height ?? 44;
      const nextHeight = Math.max(120, Math.floor(container.clientHeight - headerHeight - 14));
      setTableScrollY(current => current === nextHeight ? current : nextHeight);
    };
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(container);
    if (heading) observer.observe(heading);
    return () => observer.disconnect();
  }, [options.isLoading, options.data?.latestDate]);
  const categories = options.data?.categories ?? [], level1 = params.get("level1");
  const levelOptions = (level: "level1" | "level2") => [...new Set(categories.filter(c => level === "level1" || !level1 || c.level1 === level1).map(c => c[level]).filter((v): v is string => Boolean(v)))].sort().map(value => ({ value, label: value }));
  const months = options.data?.months ?? [];
  async function favorite(row: IndustryItem) {
    try { await api.post(`/industry-trends/keywords/${row.id}/favorite`, { enabled: !row.favorite }); await queryClient.invalidateQueries({ queryKey: ["industryKeywords"] }); }
    catch (e) { message.error(errorMessage(e)); }
  }
  async function exportKeywords() {
    setExporting(true);
    try {
      const response = await api.get<Blob>("/industry-trends/keywords/export", { params: query, responseType: "blob", timeout: 180_000 });
      const url = URL.createObjectURL(response.data), link = document.createElement("a");
      link.href = url;
      link.download = `行业趋势_${lunarMonth ? "农历" : "新历"}_${lunarMonth || month}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      message.success("导出成功");
    } catch (e) {
      if (isAxiosError(e) && e.response?.data instanceof Blob) {
        try { e.response.data = JSON.parse(await e.response.data.text()); } catch { /* 保留原始请求错误。 */ }
      }
      message.error(`导出失败：${errorMessage(e)}`);
    } finally { setExporting(false); }
  }
  const columns: ColumnsType<IndustryItem> = [
    { title: "关键词 / 类目", key: "keyword", width: 250, fixed: "left", render: (_, r) => <div><Space><Button type="text" size="small" aria-label={`${r.favorite ? "取消收藏" : "收藏"}${r.keyword}`} icon={r.favorite ? <StarFilled style={{ color: "#e9aa32" }} /> : <StarOutlined />} onClick={() => void favorite(r)} /><Button type="link" onClick={() => setDetail(r)}>{r.keyword}</Button></Space><div className="industry-cell-category">{r.level2 || r.categoryPath}{r.level3 ? ` / ${r.level3}` : ""}{r.mappingStatus === "PENDING" && <Tag color="warning">类目待确认</Tag>}</div></div> },
    { title: `历史${lunarMonth ? "农历" : "新历"}月日均走势`, key: "trend", width: 170, render: (_, r) => <Sparkline trend={r.trend} /> },
    { title: "历史峰值日期", dataIndex: "peakDate", width: 175, render: (v: string | null, r) => <div>{v || "—"}{r.peakLunarDate && <div className="industry-cell-category">农历{r.peakLunarDate}</div>}</div> },
    { title: "当期日均", key: "current", width: 115, sorter: true, render: (_, r) => fmt(r.current) },
    { title: "对比期日均", dataIndex: "previous", width: 115, render: (v: number | null) => fmt(v) },
    { title: "增长率", key: "growth", width: 120, sorter: true, render: (_, r) => r.state === "FROM_ZERO" ? <Tag color="blue">从零增长</Tag> : r.state === "INSUFFICIENT" ? <Tag>数据不足</Tag> : <Typography.Text type={r.growth && r.growth > 0 ? "danger" : undefined}>{percent(r.growth)}{r.exploding && <Tag color="volcano">暴增</Tag>}</Typography.Text> },
    { title: "日均增加值", key: "increase", width: 115, sorter: true, render: (_, r) => fmt(r.increase) },
    { title: "有效天数 / 覆盖率", key: "coverage", width: 170, render: (_, r) => <div>当期 {r.currentDays}/{periods?.currentDays ?? "—"}（{periods ? (r.currentDays / periods.currentDays * 100).toFixed(0) : "—"}%）<br />对比 {r.previousDays}/{periods?.previousDays ?? "—"}（{periods ? (r.previousDays / periods.previousDays * 100).toFixed(0) : "—"}%）</div> },
    { title: "点击率（日均）", dataIndex: "clickRate", width: 125, render: (v: number | null) => v === null ? "—" : `${(v * 100).toFixed(2)}%` },
    { title: "点击转化率（日均）", dataIndex: "conversionRate", width: 145, render: (v: number | null) => v === null ? "—" : `${(v * 100).toFixed(2)}%` },
    { title: "竞争指数（日均）", dataIndex: "competition", width: 130, render: (v: number | null) => fmt(v) },
    { title: "平均出价（日均）", dataIndex: "bid", width: 130, render: (v: number | null) => fmt(v, 2) },
  ];
  const errors = [options.error, list.error].filter(Boolean);
  return <div className="page-stack industry-page">
    {errors.length > 0 && <Alert type="error" showIcon title="加载失败" description={errorMessage(errors[0])} />}
    {!options.isLoading && !options.data?.latestDate ? <Empty description="尚未导入行业趋势数据"><Button type="primary" onClick={() => navigate("/imports?tab=INDUSTRY")}>前往数据导入</Button></Empty> : <>
      <Card className="filter-card industry-filter-card" size="small"><div className="industry-filters">
        <label>新历月份<Select aria-label="新历月份" value={month || undefined} placeholder="选择新历月份" style={{ width: 155 }} options={months.map(m => ({ value: m, label: m }))} onChange={v => update({ month: v, lunarMonth: undefined })} /></label>
        <label>农历月份<Select aria-label="农历月份" value={lunarMonth || undefined} placeholder="选择农历月份" style={{ width: 175 }} options={options.data?.lunarMonths.map(m => ({ value: m.value, label: m.label, title: `新历 ${m.start}～${m.end}` }))} onChange={v => update({ lunarMonth: v, month: undefined })} /></label>
        {(["level1", "level2"] as const).map((level, i) => <label key={level}>{["一级类目", "二级类目"][i]}<Select aria-label={["一级类目", "二级类目"][i]} allowClear showSearch optionFilterProp="label" style={{ width: 210 }} value={params.get(level) || undefined} options={levelOptions(level)} onChange={v => update({ [level]: v, ...(level === "level1" ? { level2: undefined } : {}) })} /></label>)}
        <label>关键词搜索<Input.Search aria-label="搜索关键词" placeholder="搜索关键词" key={params.get("keyword") || "empty"} defaultValue={params.get("keyword") || ""} onSearch={v => update({ keyword: v })} allowClear style={{ width: 190 }} /></label>
      </div><div className="industry-filters industry-secondary-filters">
        <Checkbox checked={params.get("favorites") === "true"} onChange={e => update({ favorites: e.target.checked ? "true" : undefined })}>我的收藏</Checkbox><Checkbox checked={params.get("exploding") === "true"} onChange={e => update({ exploding: e.target.checked ? "true" : undefined })}>只看暴增词</Checkbox><label>增长率 ≥<InputNumber aria-label="最低增长率" min={-100} value={params.has("growthFilter") ? Number(params.get("growthFilter")) : null} addonAfter="%" onChange={v => update({ growthFilter: v === null ? undefined : String(v) })} /></label>
        <label>日均指数 ≥<InputNumber aria-label="最低日均指数" min={0} value={Number(params.get("minValue") || 0)} onChange={v => update({ minValue: String(v ?? 0) })} /></label>
        <Button onClick={() => setParams(new URLSearchParams())}>重置筛选</Button>
        <Button icon={<ReloadOutlined />} onClick={() => { void queryClient.invalidateQueries({ queryKey: ["industryOptions"] }); void list.refetch(); }}>刷新数据</Button>
      </div></Card>
      <Card className="table-card table-card-products industry-table-card" size="small">
        <div className="table-heading">
          <div className="table-heading-title"><Typography.Text strong>全部关键词</Typography.Text><Tag color="blue">共 {list.data?.total.toLocaleString() ?? 0} 条</Tag><Typography.Text type="secondary" title={periods ? `当期新历 ${periods.start}～${periods.end}；对比期新历 ${periods.previousStart}～${periods.previousEnd}` : undefined}>{lunarMonth ? `按农历月统计 · ${options.data?.lunarMonths.find(m => m.value === lunarMonth)?.label ?? lunarMonth}` : `按新历月统计 · ${month}`}</Typography.Text></div>
          <div className="table-heading-actions"><Button size="small" icon={<DownloadOutlined />} loading={exporting} disabled={!list.data?.total || list.isFetching || list.isError} title="导出当前筛选和排序下的全部结果为 Excel" onClick={() => void exportKeywords()}>导出</Button><Pagination size="small" current={page} pageSize={pageSize} total={list.data?.total ?? 0} showSizeChanger showQuickJumper pageSizeOptions={[20, 50, 100]} onChange={(next, size) => update({ page: String(size === pageSize ? next : 1), pageSize: String(size) })} /></div>
        </div>
        <div className="products-table-scroll" ref={tableWrapperRef}>
          <Table<IndustryItem> rowKey="id" columns={columns} dataSource={list.data?.items ?? []} loading={list.isLoading || list.isFetching} size="small" scroll={{ x: 1900, y: tableScrollY }} pagination={false}
            onChange={(_, __, sort) => { const s = Array.isArray(sort) ? sort[0] : sort; update({ sort: s.order ? String(s.columnKey) : "current", order: s.order === "ascend" ? "asc" : "desc" }); }} />
        </div>
      </Card>
    </>}
    <Drawer title={detail?.keyword || "关键词趋势"} open={Boolean(detail)} onClose={() => setDetail(null)} size="large" styles={{ wrapper: { maxWidth: "95vw", width: 1040 } }} destroyOnHidden>{detail && <TrendChart key={`${detail.id}-${Boolean(lunarMonth)}`} id={detail.id} initialMetric={metric} lunar={Boolean(lunarMonth)} />}</Drawer>
  </div>;
}
