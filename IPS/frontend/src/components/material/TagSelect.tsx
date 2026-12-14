/**
 * 物料标签选择器：按分组展示，互斥组单选、非互斥组多选。
 *
 * 值形态：tagCode 数组（如 ['ROLE_PART','SIZE_LARGE']）。
 * 互斥性由标签字典的 exclusive 决定（ROLE/SIZE/SOURCE 互斥）。
 */
import { Select, Space, Typography } from 'antd';
import { useMemo } from 'react';
import { TAG_GROUP_LABEL, TAG_GROUP_ORDER, useMaterialTags } from '@/hooks/useMaterialTags';

export interface TagSelectProps {
  value?: string[];
  onChange?: (value: string[]) => void;
  /** 只允许选择这些分组（默认全部） */
  groups?: string[];
  disabled?: boolean;
  placeholder?: string;
  /** 紧凑模式：不展示分组提示 */
  compact?: boolean;
}

export function TagSelect({
  value = [],
  onChange,
  groups,
  disabled,
  placeholder = '选择标签',
  compact,
}: TagSelectProps) {
  const { tags } = useMaterialTags();

  const allowedGroups = groups ?? [...TAG_GROUP_ORDER];
  const visible = tags.filter(
    (t) => t.enabled !== false && allowedGroups.includes(String(t.tagGroup ?? 'OTHER')),
  );

  const exclusiveGroups = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const t of visible) {
      const group = String(t.tagGroup ?? 'OTHER');
      map.set(group, Boolean(t.exclusive));
    }
    return map;
  }, [visible]);

  const handleChange = (next: string[]) => {
    // 互斥组内只保留最后选中的一个
    const result: string[] = [];
    const byGroup = new Map<string, string[]>();
    for (const code of next) {
      const tag = visible.find((t) => t.tagCode === code);
      const group = String(tag?.tagGroup ?? 'OTHER');
      const arr = byGroup.get(group) ?? [];
      arr.push(code);
      byGroup.set(group, arr);
    }
    for (const [group, codes] of byGroup) {
      if (exclusiveGroups.get(group) && codes.length > 1) {
        result.push(codes[codes.length - 1]);
      } else {
        result.push(...codes);
      }
    }
    onChange?.(result);
  };

  return (
    <Space direction="vertical" size={4} style={{ width: '100%' }}>
      <Select
        mode="multiple"
        allowClear
        disabled={disabled}
        placeholder={placeholder}
        style={{ width: '100%' }}
        value={value}
        onChange={handleChange}
        optionFilterProp="label"
        maxTagCount="responsive"
        options={[...TAG_GROUP_ORDER]
          .filter((g) => allowedGroups.includes(g))
          .map((group) => ({
            label: `${TAG_GROUP_LABEL[group] ?? group}${exclusiveGroups.get(group) ? '（单选）' : ''}`,
            title: TAG_GROUP_LABEL[group] ?? group,
            options: visible
              .filter((t) => String(t.tagGroup ?? 'OTHER') === group)
              .map((t) => ({ label: t.tagName, value: t.tagCode })),
          }))
          .filter((g) => g.options.length > 0)}
      />
      {!compact && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          结构角色必选 1 个；尺寸/来源组内互斥；关键性与管理属性可多选
        </Typography.Text>
      )}
    </Space>
  );
}

export default TagSelect;
