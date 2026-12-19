import { Select } from "antd";

export type CategoryLevel = "level1" | "level2" | "level3";
export type CategoryPeriod = { weekStart: string; weekEnd: string; latestDate?: string };
export type CategoryPeriodOptions = Record<CategoryLevel, string[]> & {
  latestPeriods?: Record<CategoryLevel, Record<string, CategoryPeriod>>;
  latestWeekStart?: string;
};

export function CategoryPeriodSelect({ id, level, categories, value, onChange, disabled, placeholder = "全部（可多选）" }: {
  id: string;
  level: CategoryLevel;
  categories?: CategoryPeriodOptions;
  value?: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const periods = categories?.latestPeriods?.[level];
  const latestWeekStart = categories?.latestWeekStart;
  const options = (categories?.[level] ?? []).map((name) => ({
    label: name,
    value: name,
    period: periods && Object.hasOwn(periods, name) ? periods[name] : undefined,
  }));

  return (
    <Select
      id={id}
      mode="multiple"
      allowClear
      showSearch={{ optionFilterProp: "label" }}
      maxTagCount="responsive"
      disabled={disabled}
      value={value ?? []}
      onChange={onChange}
      placeholder={placeholder}
      options={options}
      popupMatchSelectWidth={false}
      popupAlign={{ overflow: { adjustX: true, adjustY: true, shiftX: true, shiftY: true } }}
      classNames={{ popup: { root: "category-period-popup" } }}
      optionRender={({ data: { label, period } }) => {
        const isLatest = period?.weekStart === latestWeekStart;
        const title = period?.latestDate
          ? `最近有数据的日期：${period.latestDate}`
          : isLatest ? "最新周" : "历史周期";
        return (
          <div className="category-period-option">
            <span>{label}</span>
            {period ? (
              <span className={isLatest ? "category-period-range is-latest" : "category-period-range"} title={title}>
                {period.weekStart} 至 {period.weekEnd}
              </span>
            ) : latestWeekStart && <span className="category-period-range">暂无数据</span>}
          </div>
        );
      }}
    />
  );
}
