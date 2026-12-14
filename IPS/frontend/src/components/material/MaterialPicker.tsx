/**
 * 物料选择器：远程搜索（编码/名称/规格/型号/行业编码）+ 标签过滤 + 类型过滤。
 *
 * 替代原先「一次性拉 100 条物料」的硬编码下拉（IPS-082）。
 */
import { Select, Space, Tag } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getApiData } from '@/utils/apiResponse';
import { listMaterialOptions, type TagChip } from '@/services/materials';

export interface MaterialOption {
  value: string;
  label: string;
  materialNo: string;
  name?: string | null;
  spec?: string | null;
  modelNo?: string | null;
  unit?: string | null;
  industryCode?: string | null;
  manufacturer?: string | null;
  enabled?: boolean;
  tags?: TagChip[];
  role?: string | null;
  nodeType?: string | null;
}

export interface MaterialPickerProps {
  value?: string;
  onChange?: (value: string | undefined, option?: MaterialOption) => void;
  /** ROLE 过滤：ROOT / ASSEMBLY / PART */
  role?: 'ROOT' | 'ASSEMBLY' | 'PART' | '';
  /** 标签过滤（编码） */
  tagCodes?: string[];
  placeholder?: string;
  disabled?: boolean;
  allowClear?: boolean;
  style?: React.CSSProperties;
  /** 已选但不在选项里的回显文本（如编辑态回显物料名） */
  fallbackLabel?: string;
  size?: 'small' | 'middle' | 'large';
  autoFocus?: boolean;
}

let optionCache = new Map<string, MaterialOption>();
const OPTION_CACHE_MAX = 400;

function cacheOptions(items: MaterialOption[]) {
  for (const it of items) {
    if (optionCache.size >= OPTION_CACHE_MAX) optionCache.clear();
    optionCache.set(it.value, it);
  }
}

export function MaterialPicker({
  value,
  onChange,
  role = '',
  tagCodes,
  placeholder = '搜索物料编码 / 名称',
  disabled,
  allowClear = true,
  style,
  fallbackLabel,
  size,
  autoFocus,
}: MaterialPickerProps) {
  const [options, setOptions] = useState<MaterialOption[]>(() =>
    value && optionCache.has(value) ? [optionCache.get(value)!] : [],
  );
  const [loading, setLoading] = useState(false);
  const keywordRef = useRef('');
  const timer = useRef<number | null>(null);

  const load = useCallback(
    async (keyword: string) => {
      setLoading(true);
      try {
        const res = await listMaterialOptions({
          keyword,
          tagCodes,
          role: role || undefined,
          limit: 50,
          includeDisabled: true,
        });
        const data = getApiData<{ items: MaterialOption[] }>(res);
        const items = data?.items ?? [];
        cacheOptions(items);
        setOptions(items);
      } finally {
        setLoading(false);
      }
    },
    [role, tagCodes],
  );

  useEffect(() => {
    void load('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, (tagCodes ?? []).join(',')]);

  const handleSearch = (keyword: string) => {
    keywordRef.current = keyword;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void load(keywordRef.current);
    }, 260);
  };

  const merged = useMemo(() => {
    const map = new Map<string, MaterialOption>();
    for (const o of options) map.set(o.value, o);
    if (value && !map.has(value)) {
      const cached = optionCache.get(value);
      map.set(value, cached ?? { value, label: fallbackLabel ?? value, materialNo: '', role: null });
    }
    return [...map.values()];
  }, [options, value, fallbackLabel]);

  return (
    <Select
      showSearch
      allowClear={allowClear}
      disabled={disabled}
      size={size}
      autoFocus={autoFocus}
      style={{ width: '100%', ...style }}
      placeholder={placeholder}
      value={value}
      loading={loading}
      filterOption={false}
      onSearch={handleSearch}
      onChange={(val) => {
        const opt = merged.find((o) => o.value === val);
        onChange?.(val, opt);
      }}
      options={merged.map((o) => ({
        value: o.value,
        label: (
          <Space size={6} style={{ maxWidth: '100%' }}>
            <span style={{ fontFamily: 'monospace' }}>{o.materialNo}</span>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.name}</span>
            {o.unit ? <Tag style={{ marginInlineEnd: 0 }}>{o.unit}</Tag> : null}
            {o.enabled === false ? (
              <Tag color="red" style={{ marginInlineEnd: 0 }}>
                停用
              </Tag>
            ) : null}
          </Space>
        ),
        title: `${o.materialNo} ${o.name ?? ''}`,
        // Select 的搜索文本走 label 字符串
        labelText: `${o.materialNo} ${o.name ?? ''}`,
      }))}
    />
  );
}

export default MaterialPicker;
