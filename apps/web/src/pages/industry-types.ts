export interface IndustryCategory { path: string; level1: string | null; level2: string | null; level3: string | null; status: string }
export interface IndustryOptions { latestDate: string | null; firstDate: string | null; defaultMonth: string | null; months: string[]; categories: IndustryCategory[];
  defaultLunarMonth: string | null; lunarMonths: { value: string; label: string; start: string; end: string }[] }
export interface IndustryPeriods { start: string; end: string; previousStart: string; previousEnd: string; currentDays: number; previousDays: number; partial: boolean }
export interface IndustryItem { id: number; keyword: string; categoryPath: string; level1: string | null; level2: string | null; level3: string | null; mappingStatus: string;
  current: number | null; previous: number | null; growth: number | null; increase: number | null; state: string; currentDays: number; previousDays: number;
  clickRate: number | null; conversionRate: number | null; competition: number | null; bid: number | null; favorite: boolean; exploding: boolean;
  peakDate: string | null; peakLunarDate: string | null; peakValue: number | null; trend: { month: string; value: number | null }[] }
export interface IndustryList { items: IndustryItem[]; total: number; periods: IndustryPeriods | null }
export interface IndustryCategoryRank { level1: string | null; level2: string | null; level3: string | null; name: string; words: number; comparable: number; explosions: number; rising: number; medianGrowth: number | null; representatives: string[] }
export interface IndustryOpportunity { categories: IndustryCategoryRank[]; heatmap: { level1: string | null; level2: string | null; level3: string | null; month: string; growth: number | null }[]; periods: IndustryPeriods | null }
export interface IndustryPoint { date: string; exposure: number | null; clicks: number | null; clickRate: number | null; conversionRate: number | null; competition: number | null; bid: number | null }
export interface IndustryCalendarDay { date: string; lunarMonthKey: string; lunarMonthLabel: string; lunarDate: string }
export interface IndustryDetail { id: number; keyword: string; categoryPath: string; points: IndustryPoint[]; calendar: IndustryCalendarDay[] }
