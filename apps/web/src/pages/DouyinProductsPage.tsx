import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Checkbox, Empty, Image, Input, InputNumber, Segmented, Select, Space, Table, Tag, Tooltip, Typography, message } from "antd";
import { FilterOutlined, LinkOutlined, ReloadOutlined, SearchOutlined, StarFilled, StarOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import dayjs from "dayjs";
import { api, errorMessage } from "../api";
import { useAuth } from "../auth/AuthContext";
import { DouyinFavoriteAssignmentModal } from "../components/DouyinFavoriteAssignmentModal";
import { ProductFilterKeywordsModal } from "../components/ProductFilterKeywordsModal";

type Metric = { raw: string | null; min: number | null; max: number | null; median: number | null };
interface TrendPoint {
  weekStart: string;
  weekEnd: string;
  raw: string | null;
  min: number | null;
  max: number | null;
  median: number | null;
}
interface DouyinProduct {
  productId: string;
  productName: string;
  productUrl: string | null;
  imageUrl: string | null;
  shopId: string | null;
  shopName: string | null;
  latestCategoryPath: string | null;
  latestWeekStart: string | null;
  latestWeekEnd: string | null;
  latestRank: number | null;
  latestRankChange: string | null;
  productPriceBand: string | null;
  dealAmount: Metric;
  clickPeople: Metric;
  orderCount: Metric;
  historyWeekCount: number;
  isFavorited: boolean;
  favoriteCount?: number;
  favoriteUsers?: Array<{ userId: string; name: string; username: string; department: string | null; favoritedAt: string }>;
  dealAmountTrend: TrendPoint[];
}
interface DouyinPageResult {
  items: DouyinProduct[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  nextCursor: string | null;
}
interface CategoryNode {
  id: string;
  name: string;
  fullPath: string;
  depth: number;
  value: string;
  title: string;
  children: CategoryNode[];
}
interface Filters {
  keyword?: string;
  categoryLevel1?: string[];
  categoryLevel2?: string[];
  categoryLevel3?: string[];
  categoryLevel4?: string[];
  periodStarts?: string[];
  orderCountMin?: number;
  orderCountMax?: number;
  favoritesOnly?: boolean;
}
interface TableRow extends DouyinProduct {}

const CATEGORY_FIELDS = ["categoryLevel1", "categoryLevel2", "categoryLevel3", "categoryLevel4"] as const;
const CATEGORY_LABELS = ["一级类目", "二级类目", "三级类目", "四级类目"];

function numberText(value: number | null | undefined) {
  return value === null || value === undefined ? "—" : value.toLocaleString("zh-CN", { maximumFractionDigits: 1 });
}

function metricCell(metric: Metric) {
  return (
    <div className="metric-summary" title={metric.raw ?? undefined}>
      <span>最小：{numberText(metric.min)}</span>
      <span>最大：{numberText(metric.max)}</span>
      <strong>中值：{numberText(metric.median)}</strong>
    </div>
  );
}

const DealAmountTrend = memo(function DealAmountTrend({ points }: { points: TrendPoint[] }) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const validPoints = points.filter((point) => point.median !== null || point.min !== null || point.max !== null);
  if (!validPoints.length) return <Typography.Text type="secondary">暂无趋势</Typography.Text>;

  const lowerValues = validPoints.map((point) => point.min ?? point.median ?? point.max ?? 0);
  const upperValues = validPoints.map((point, index) => Math.max(lowerValues[index], point.max ?? point.median ?? lowerValues[index]));
  const chartWidth = 495;
  const chartHeight = 158;
  const plot = { left: 48, right: 10, top: 25, bottom: 27 };
  const plotWidth = chartWidth - plot.left - plot.right;
  const plotHeight = chartHeight - plot.top - plot.bottom;
  const maxValue = Math.max(1, ...upperValues, ...validPoints.map((point) => point.median ?? 0));
  const axisMax = Math.max(4, Math.ceil((maxValue * 1.18) / 4) * 4);
  const yFor = (value: number) => plot.top + plotHeight - (Math.max(0, value) / axisMax) * plotHeight;
  const chartPoints = validPoints.map((point, index) => {
    const lower = lowerValues[index];
    const upper = upperValues[index];
    const medianY = point.median === null ? null : yFor(point.median);
    return {
      point,
      x: validPoints.length === 1 ? plot.left + plotWidth / 2 : plot.left + (index / (validPoints.length - 1)) * plotWidth,
      y: medianY ?? yFor((lower + upper) / 2),
      lowerY: yFor(lower),
      upperY: yFor(upper),
      medianY,
    };
  });
  const bandPoints = [
    ...chartPoints.map((point) => `${point.x},${point.upperY}`),
    ...chartPoints.slice().reverse().map((point) => `${point.x},${point.lowerY}`),
  ].join(" ");
  let medianPath = "";
  let hasPreviousMedian = false;
  chartPoints.forEach((point) => {
    if (point.medianY === null) {
      hasPreviousMedian = false;
      return;
    }
    medianPath += `${hasPreviousMedian ? "L" : "M"} ${point.x} ${point.medianY} `;
    hasPreviousMedian = true;
  });
  const labelStep = Math.max(1, Math.ceil((validPoints.length - 1) / 5));
  const labelIndices = validPoints.map((_, index) => index).filter((index) => index === 0 || index === validPoints.length - 1 || index % labelStep === 0);
  const hoveredPoint = hoveredIndex === null ? null : chartPoints[hoveredIndex];
  const tooltipLeft = hoveredPoint
    ? Math.max(2, Math.min(hoveredPoint.x > chartWidth * 0.62 ? hoveredPoint.x - 174 : hoveredPoint.x + 10, chartWidth - 174))
    : 0;
  const tooltipTop = hoveredPoint
    ? Math.max(2, Math.min(hoveredPoint.y > chartHeight * 0.62 ? hoveredPoint.y - 88 : hoveredPoint.y + 10, chartHeight - 88))
    : 0;

  return (
    <div className="buyer-trend-cell douyin-trend-cell" role="group" aria-label="最近12周成交金额趋势，包含中值折线和金额区间">
      <div className="buyer-trend-legend">
        <span><i className="buyer-trend-legend-range" />金额区间</span>
        <span><i className="buyer-trend-legend-median" />成交金额中值</span>
      </div>
      <div className="buyer-trend-chart-wrap">
        <svg className="buyer-trend-chart" viewBox={`0 0 ${chartWidth} ${chartHeight}`} role="img" aria-label="最近12周成交金额中值及区间趋势">
          {[0, 1, 2, 3, 4].map((step) => {
            const value = axisMax * step / 4;
            const y = yFor(value);
            return <g key={step}><line x1={plot.left} y1={y} x2={chartWidth - plot.right} y2={y} stroke="#e9edf5" strokeDasharray="3 3" /><text x={plot.left - 7} y={y + 3} fill="#8792a8" fontSize="9" textAnchor="end">{numberText(value)}</text></g>;
          })}
          <line x1={plot.left} y1={plot.top + plotHeight} x2={chartWidth - plot.right} y2={plot.top + plotHeight} stroke="#d9deea" />
          <polygon points={bandPoints} fill="rgba(168, 204, 53, 0.18)" />
          {hoveredPoint && <line x1={hoveredPoint.x} y1={plot.top} x2={hoveredPoint.x} y2={plot.top + plotHeight} stroke="#aeb7c8" strokeDasharray="3 3" />}
          <path d={medianPath} fill="none" stroke="#595c83" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          {chartPoints.map((point, index) => (
            <g key={`${point.point.weekStart}-${index}`} tabIndex={0} role="button"
              aria-label={`${dayjs(point.point.weekStart).format("YYYY-MM-DD")}，成交金额中值 ${numberText(point.point.median)}`}
              onMouseEnter={() => setHoveredIndex(index)} onMouseLeave={() => setHoveredIndex(null)}
              onFocus={() => setHoveredIndex(index)} onBlur={() => setHoveredIndex(null)}
              style={{ cursor: "crosshair", outline: "none" }}>
              {point.medianY !== null && (
                <>
                  <text x={point.x} y={point.medianY - 9} fill="#45496f" stroke="#fff" strokeWidth="3" paintOrder="stroke"
                    fontSize="10" fontWeight="700" textAnchor={index === 0 ? "start" : index === chartPoints.length - 1 ? "end" : "middle"}>
                    {numberText(point.point.median)}
                  </text>
                  <circle cx={point.x} cy={point.medianY} r="3.3" fill="#595c83" stroke="#fff" strokeWidth="1.2" />
                </>
              )}
              <circle cx={point.x} cy={point.y} r="9" fill="transparent"><title>{`${dayjs(point.point.weekStart).format("YYYY-MM-DD")}：${numberText(point.point.median)}`}</title></circle>
            </g>
          ))}
          {labelIndices.map((index) => {
            const point = chartPoints[index];
            return <text key={index} x={point.x} y={chartHeight - 6} fill="#8792a8" fontSize="9"
              textAnchor={index === 0 ? "start" : index === chartPoints.length - 1 ? "end" : "middle"}>
              {dayjs(point.point.weekStart).format("MM/DD")}
            </text>;
          })}
        </svg>
        {hoveredPoint && (
          <div className="buyer-trend-tooltip" style={{ left: tooltipLeft, top: tooltipTop }}>
            <strong>{dayjs(hoveredPoint.point.weekStart).format("YYYY-MM-DD")} 至 {dayjs(hoveredPoint.point.weekEnd).format("MM-DD")}</strong>
            <span>原始值：{hoveredPoint.point.raw ?? "—"}</span>
            <span>最小值：{numberText(hoveredPoint.point.min)}</span>
            <span>最大值：{numberText(hoveredPoint.point.max)}</span>
            <span>中值：{numberText(hoveredPoint.point.median)}</span>
          </div>
        )}
      </div>
    </div>
  );
});

function openProductUrl(url: string | null) {
  if (url) window.open(url, "_blank", "noopener,noreferrer");
}

export function DouyinProductsPage() {
  const [draft, setDraft] = useState<Filters>({});
  const [filters, setFilters] = useState<Filters>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [cursorByPage, setCursorByPage] = useState<Record<number, string | null>>({ 1: null });
  const [favoriteLoadingId, setFavoriteLoadingId] = useState<string | null>(null);
  const [favoriteAssignmentProduct, setFavoriteAssignmentProduct] = useState<DouyinProduct | null>(null);
  const [teamFavoritesMode, setTeamFavoritesMode] = useState(false);
  const [memberKeyword, setMemberKeyword] = useState("");
  const [blockedOnly, setBlockedOnly] = useState(false);
  const [keywordModalOpen, setKeywordModalOpen] = useState(false);
  const [keywordRevision, setKeywordRevision] = useState(0);
  const [tableScrollY, setTableScrollY] = useState(400);
  const tableWrapperRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN" || user?.role === "SUPER_ADMIN";
  const cursor = page > 1 ? cursorByPage[page] ?? undefined : undefined;

  const params = useMemo(() => {
    const categoryPaths = [...CATEGORY_FIELDS].reverse().map((field) => filters[field]).find((paths) => paths?.length);
    return {
      page,
      pageSize,
      cursor,
      keyword: filters.keyword?.trim() || undefined,
      categoryPaths: categoryPaths?.length ? JSON.stringify(categoryPaths) : undefined,
      periodStarts: filters.periodStarts?.join(",") || undefined,
      orderCountMin: filters.orderCountMin,
      orderCountMax: filters.orderCountMax,
      favoritesOnly: filters.favoritesOnly || undefined,
      blockedOnly,
    };
  }, [page, pageSize, cursor, filters, blockedOnly]);

  const listQuery = useQuery({
    queryKey: ["douyin-products", user?.id, params, keywordRevision],
    queryFn: async ({ signal }) => (await api.get<DouyinPageResult>("/douyin-products", { params, signal })).data,
    enabled: !(isAdmin && teamFavoritesMode),
  });
  const teamParams = useMemo(() => ({ ...params, favoritesOnly: undefined, memberKeyword: memberKeyword.trim() || undefined }), [params, memberKeyword]);
  const teamQuery = useQuery({
    queryKey: ["douyin-team-favorites", user?.id, teamParams, keywordRevision],
    queryFn: async ({ signal }) => (await api.get<DouyinPageResult>("/douyin-products/team-favorites", { params: teamParams, signal })).data,
    enabled: isAdmin && teamFavoritesMode,
  });
  const categoriesQuery = useQuery({
    queryKey: ["douyin-categories"],
    queryFn: async ({ signal }) => (await api.get<{ items: CategoryNode[] }>("/douyin-products/categories", { signal })).data,
  });
  const categoryOptions = useMemo(() => {
    const levels: CategoryNode[][] = [categoriesQuery.data?.items ?? []];
    for (let level = 0; level < CATEGORY_FIELDS.length - 1; level++) {
      const selected = new Set(draft[CATEGORY_FIELDS[level]] ?? []);
      levels.push(levels[level].filter((node) => selected.has(node.fullPath)).flatMap((node) => node.children));
    }
    return levels.map((nodes) => nodes.map((node) => ({ label: node.name, value: node.fullPath, title: node.fullPath })));
  }, [categoriesQuery.data, draft.categoryLevel1, draft.categoryLevel2, draft.categoryLevel3]);
  const periodsQuery = useQuery({
    queryKey: ["douyin-periods"],
    queryFn: async ({ signal }) => (await api.get<{ periods: string[] }>("/douyin-products/periods", { signal })).data,
  });
  const activeQuery = isAdmin && teamFavoritesMode ? teamQuery : listQuery;
  const data = activeQuery.data;

  useEffect(() => {
    const container = tableWrapperRef.current;
    if (!container) return;
    const header = container.querySelector<HTMLElement>(".ant-table-thead");
    const updateTableHeight = () => {
      const headerHeight = header?.getBoundingClientRect().height ?? 44;
      const nextHeight = Math.max(1, Math.floor(container.clientHeight - headerHeight - 2));
      setTableScrollY((current) => current === nextHeight ? current : nextHeight);
    };
    updateTableHeight();
    const observer = new ResizeObserver(updateTableHeight);
    observer.observe(container);
    if (header) observer.observe(header);
    return () => observer.disconnect();
  }, []);

  function resetPagination() {
    setPage(1);
    setCursorByPage({ 1: null });
  }
  function changeCategory(level: number, value: string[]) {
    setDraft((current) => {
      const next = { ...current, [CATEGORY_FIELDS[level]]: value };
      for (const field of CATEGORY_FIELDS.slice(level + 1)) next[field] = [];
      return next;
    });
  }
  async function applyKeywordSettings() {
    await Promise.all([
      queryClient.cancelQueries({ queryKey: ["douyin-products"] }),
      queryClient.cancelQueries({ queryKey: ["douyin-team-favorites"] }),
    ]);
    resetPagination();
    setKeywordRevision((current) => current + 1);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["douyin-products"] }),
      queryClient.invalidateQueries({ queryKey: ["douyin-team-favorites"] }),
    ]);
  }
  function applyFilters() {
    if (draft.orderCountMin !== undefined && draft.orderCountMax !== undefined && draft.orderCountMin > draft.orderCountMax) {
      message.warning("成交订单数最小值不能大于最大值。");
      return;
    }
    resetPagination();
    setFilters({ ...draft });
  }
  function resetFilters() {
    setDraft({});
    setFilters({});
    resetPagination();
  }
  function goToNextPage() {
    if (!data?.nextCursor || !data.hasNextPage) return;
    const nextPage = page + 1;
    setCursorByPage((current) => ({ ...current, [nextPage]: data.nextCursor }));
    setPage(nextPage);
  }
  async function refreshFavorites() {
    await Promise.all([
      queryClient.cancelQueries({ queryKey: ["douyin-products"] }),
      queryClient.cancelQueries({ queryKey: ["douyin-team-favorites"] }),
    ]);
    if (filters.favoritesOnly || teamFavoritesMode) resetPagination();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["douyin-products"] }),
      queryClient.invalidateQueries({ queryKey: ["douyin-team-favorites"] }),
    ]);
  }
  async function toggleFavorite(item: DouyinProduct) {
    setFavoriteLoadingId(item.productId);
    try {
      const path = `/douyin-products/${encodeURIComponent(item.productId)}/favorite`;
      if (item.isFavorited) await api.delete(path);
      else await api.post(path);
      if (filters.favoritesOnly || teamFavoritesMode) resetPagination();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["douyin-products"] }),
        queryClient.invalidateQueries({ queryKey: ["douyin-team-favorites"] }),
      ]);
    } catch (error) {
      message.error(`收藏操作失败：${errorMessage(error)}`);
    } finally {
      setFavoriteLoadingId(null);
    }
  }

  const columns: ColumnsType<TableRow> = [
    {
      title: "商品", dataIndex: "productName", key: "productName", width: 360, fixed: "left",
      render: (_value, item) => (
        <div className="product-cell">
          <Image src={item.imageUrl || undefined} width={120} height={120} className="product-thumb" loading="lazy"
            fallback="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Crect width='100%25' height='100%25' fill='%23edf1f7'/%3E%3C/svg%3E" />
          <div className="product-cell-copy">
            <div className="product-category" title={item.latestCategoryPath ?? undefined}>{item.latestCategoryPath || "未分类"}</div>
            <Typography.Text className="product-name-link">{item.productName}</Typography.Text>
            <div className="product-meta-row">
              <Typography.Text type="secondary" className="product-id">ID：{item.productId}</Typography.Text>
              <Button type="link" size="small" icon={<LinkOutlined />} disabled={!item.productUrl}
                className="open-product-link" onClick={() => openProductUrl(item.productUrl)}>打开链接</Button>
            </div>
            <div className="product-shop-row">
              <Typography.Text type="secondary" className="product-shop-name">店铺：{item.shopName || item.shopId || "—"}</Typography.Text>
            </div>
            <div className="product-count-row">
              <span>上榜周数：<strong>{item.historyWeekCount} 周</strong></span>
            </div>
          </div>
        </div>
      ),
    },
    {
      title: "收藏", key: "favorite", width: 58, align: "center",
      render: (_value, item) => (
        <Space orientation="vertical" size={4}>
          <Tooltip title={item.isFavorited ? "取消收藏" : "收藏商品"}>
            <Button type="text" size="small" className={item.isFavorited ? "favorite-button is-favorited" : "favorite-button"}
              icon={item.isFavorited ? <StarFilled /> : <StarOutlined />} loading={favoriteLoadingId === item.productId}
              aria-label={item.isFavorited ? "取消收藏" : "收藏商品"} aria-pressed={item.isFavorited}
              onClick={() => void toggleFavorite(item)} />
          </Tooltip>
          {isAdmin && <Button type="link" size="small" aria-label="分配收藏" style={{ paddingInline: 0 }}
            onClick={() => setFavoriteAssignmentProduct(item)}>分配</Button>}
        </Space>
      ),
    },
    { title: "最近12周成交金额趋势", key: "dealAmountTrend", width: 525, render: (_value, item) => <DealAmountTrend points={item.dealAmountTrend} /> },
    { title: "商品价格带", dataIndex: "productPriceBand", key: "priceBand", width: 120, render: (value: string | null) => value || "—" },
    { title: "成交金额", key: "dealAmount", width: 113, render: (_value, item) => metricCell(item.dealAmount) },
    { title: "商品点击人数", key: "clickPeople", width: 113, render: (_value, item) => metricCell(item.clickPeople) },
    { title: "成交订单数", key: "orderCount", width: 113, render: (_value, item) => metricCell(item.orderCount) },
  ];

  if (isAdmin && teamFavoritesMode) {
    columns.splice(3, 0, {
      title: "收藏成员", key: "favoriteMembers", width: 190,
      render: (_value, item) => {
        const members = item.favoriteUsers ?? [];
        const names = members.map((member) => member.name).filter(Boolean);
        return (
          <Tooltip title={members.map((member) => `${member.name}（${member.username}）${member.department ? ` · ${member.department}` : ""}`).join("、")}>
            <span>{names.slice(0, 3).join("、")}{names.length > 3 ? ` 等 ${names.length} 人` : ""} <Tag>{item.favoriteCount ?? names.length} 人</Tag></span>
          </Tooltip>
        );
      },
    });
  }

  const scrollX = columns.reduce((total, column) => total + (typeof column.width === "number" ? column.width : 0), 0) + 48;

  return (
    <div className="page-stack products-page douyin-products-page">
      <Card className="filter-card filter-card-compact" bordered={false}>
        <div className="filter-title"><FilterOutlined /> 筛选抖音商品</div>
        <div className="filter-grid">
          <div className="filter-field filter-field-keyword">
            <label htmlFor="douyin-keyword">商品搜索</label>
            <Input id="douyin-keyword" allowClear value={draft.keyword}
              onChange={(event) => setDraft((current) => ({ ...current, keyword: event.target.value }))}
              onPressEnter={applyFilters} prefix={<SearchOutlined />} placeholder="商品名称 / 商品ID / 店铺" />
          </div>
          <div className="filter-field">
            <label htmlFor="douyin-periods">统计周期</label>
            <Select id="douyin-periods" mode="multiple" allowClear showSearch optionFilterProp="label" maxTagCount="responsive"
              value={draft.periodStarts ?? []} onChange={(value) => setDraft((current) => ({ ...current, periodStarts: value }))}
              placeholder="全部周期（可多选）"
              options={(periodsQuery.data?.periods ?? []).map((value) => ({ label: dayjs(value).format("YYYY-MM-DD"), value }))} />
          </div>
          {CATEGORY_FIELDS.map((field, level) => (
            <div className="filter-field" key={field}>
              <label htmlFor={`douyin-category-level${level + 1}`}>{CATEGORY_LABELS[level]}</label>
              <Select id={`douyin-category-level${level + 1}`} mode="multiple" allowClear showSearch
                optionFilterProp="label" maxTagCount="responsive" value={draft[field] ?? []}
                disabled={level > 0 && !draft[CATEGORY_FIELDS[level - 1]]?.length}
                onChange={(value) => changeCategory(level, value)} placeholder="全部（可多选）"
                options={categoryOptions[level]} />
            </div>
          ))}
          <div className="filter-field filter-field-range filter-field-second-row">
            <label htmlFor="douyin-orders-min">成交订单数</label>
            <div className="filter-range-control">
              <InputNumber id="douyin-orders-min" min={0} precision={0} value={draft.orderCountMin}
                onChange={(value) => setDraft((current) => ({ ...current, orderCountMin: value === null ? undefined : Number(value) }))} placeholder="最小" />
              <span className="filter-range-separator" aria-hidden="true">-</span>
              <InputNumber id="douyin-orders-max" min={0} precision={0} value={draft.orderCountMax}
                onChange={(value) => setDraft((current) => ({ ...current, orderCountMax: value === null ? undefined : Number(value) }))} placeholder="最大" />
            </div>
          </div>
          {isAdmin && teamFavoritesMode ? (
            <div className="filter-field filter-field-favorites filter-field-second-row">
              <label htmlFor="douyin-member-keyword">收藏成员</label>
              <Input id="douyin-member-keyword" allowClear value={memberKeyword}
                onChange={(event) => { setMemberKeyword(event.target.value); resetPagination(); }} placeholder="姓名 / 账号 / 部门" />
            </div>
          ) : (
            <div className="filter-field filter-field-favorites filter-field-second-row">
              <label htmlFor="douyin-favorites">收藏范围</label>
              <Checkbox id="douyin-favorites" checked={draft.favoritesOnly ?? false}
                onChange={(event) => setDraft((current) => ({ ...current, favoritesOnly: event.target.checked || undefined }))}>仅看我的收藏</Checkbox>
            </div>
          )}
          <Space className="filter-actions">
            <Button type="primary" onClick={applyFilters}>查询</Button>
            <Button onClick={resetFilters}>重置</Button>
            <Button icon={<ReloadOutlined />} onClick={() => void activeQuery.refetch()}>刷新数据</Button>
          </Space>
        </div>
      </Card>

      {activeQuery.isError && <Alert type="error" showIcon message="抖音商品加载失败" description={errorMessage(activeQuery.error)}
        action={<Button onClick={() => void activeQuery.refetch()}>重试</Button>} />}
      {(categoriesQuery.isError || periodsQuery.isError) && <Alert type="warning" showIcon message="部分筛选选项加载失败"
        action={<Button onClick={() => { void categoriesQuery.refetch(); void periodsQuery.refetch(); }}>重新加载</Button>} />}
      <Card className="table-card table-card-products" bordered={false}>
        <div className="table-heading">
          <div className="table-heading-title">
            <Segmented aria-label="商品屏蔽状态" value={blockedOnly ? "blocked" : "visible"}
              options={[{ label: "正常商品", value: "visible" }, { label: "屏蔽品", value: "blocked" }]}
              onChange={(value) => { setBlockedOnly(value === "blocked"); resetPagination(); }} />
            <Button icon={<FilterOutlined />} onClick={() => setKeywordModalOpen(true)}>过滤关键词</Button>
            {isAdmin && (
              <Segmented aria-label="商品收藏范围" value={teamFavoritesMode ? "team" : "all"}
                options={[{ label: "全部商品", value: "all" }, { label: "成员收藏", value: "team" }]}
                onChange={(value) => { setTeamFavoritesMode(value === "team"); resetPagination(); }} />
            )}
          </div>
          <Space wrap className="table-heading-actions">
            <Space size={8}>
              <Button size="small" disabled={page <= 1 || activeQuery.isFetching} onClick={() => setPage((current) => Math.max(1, current - 1))}>上一页</Button>
              <Typography.Text type="secondary">第 {page} / {Math.max(1, data?.totalPages ?? 0)} 页</Typography.Text>
              <Button size="small" disabled={!data?.hasNextPage || !data.nextCursor || activeQuery.isFetching} onClick={goToNextPage}>下一页</Button>
              <Select size="small" value={pageSize} style={{ width: 104 }}
                options={[{ label: "50 条/页", value: 50 }, { label: "100 条/页", value: 100 }]}
                onChange={(value) => { setPageSize(value); resetPagination(); }} />
            </Space>
            <Tag color="blue">共 {(data?.total ?? 0).toLocaleString()} 件</Tag>
          </Space>
        </div>
        <div className="products-table-scroll" ref={tableWrapperRef}
          style={{ "--douyin-table-body-height": `${tableScrollY}px` } as CSSProperties}>
          <Table<TableRow> virtual rowKey="productId" columns={columns} dataSource={data?.items ?? []}
            loading={activeQuery.isLoading || activeQuery.isFetching} pagination={false} size="middle"
            scroll={{ x: scrollX, y: tableScrollY }}
            locale={{ emptyText: <Empty description={blockedOnly ? "暂无符合当前条件的屏蔽品" : "暂无符合条件的抖音商品，请调整筛选条件或导入短视频榜数据"} /> }} />
        </div>
      </Card>

      {keywordModalOpen && user && (
        <ProductFilterKeywordsModal platform="douyin" userId={user.id} onClose={() => setKeywordModalOpen(false)} onSaved={applyKeywordSettings} />
      )}
      {isAdmin && user && favoriteAssignmentProduct && (
        <DouyinFavoriteAssignmentModal product={favoriteAssignmentProduct} userId={user.id}
          onClose={() => setFavoriteAssignmentProduct(null)} onSaved={refreshFavorites} />
      )}
    </div>
  );
}
