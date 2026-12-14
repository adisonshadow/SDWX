/**
 * 物料标签字典 hook：全局缓存一次，供标签选择/过滤/徽标复用。
 */
import { useCallback, useEffect, useState } from 'react';
import { getApiData } from '@/utils/apiResponse';
import { listMaterialTags, type MaterialTagDto } from '@/services/materials';

let cache: { at: number; items: MaterialTagDto[] } | null = null;
const TTL_MS = 60_000;

export interface UseMaterialTagsResult {
  tags: MaterialTagDto[];
  loading: boolean;
  reload: (force?: boolean) => Promise<void>;
}

export function useMaterialTags(): UseMaterialTagsResult {
  const [tags, setTags] = useState<MaterialTagDto[]>(cache?.items ?? []);
  const [loading, setLoading] = useState(!cache);

  const reload = useCallback(async (force = false) => {
    if (!force && cache && Date.now() - cache.at < TTL_MS) {
      setTags(cache.items);
      return;
    }
    setLoading(true);
    try {
      const res = await listMaterialTags();
      const data = getApiData<{ items: MaterialTagDto[] }>(res);
      const items = data?.items ?? [];
      cache = { at: Date.now(), items };
      setTags(items);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { tags, loading, reload };
}

/** 清空标签缓存（标签字典维护后调用） */
export function invalidateMaterialTagCache(): void {
  cache = null;
}

export const TAG_GROUP_ORDER = ['ROLE', 'SIZE', 'SOURCE', 'CRITICALITY', 'OTHER'] as const;
export const TAG_GROUP_LABEL: Record<string, string> = {
  ROLE: '结构角色',
  SIZE: '尺寸级别',
  SOURCE: '加工来源',
  CRITICALITY: '关键性',
  OTHER: '管理属性',
};
