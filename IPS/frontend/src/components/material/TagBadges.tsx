/**
 * 物料标签徽标：按分组配色展示。
 */
import { Tag, Tooltip } from 'antd';
import type { TagChip } from '@/services/materials';

export interface TagBadgesProps {
  tags?: TagChip[];
  /** 最多展示几个，其余折叠为 +N */
  max?: number;
  size?: 'default' | 'small';
}

export function TagBadges({ tags, max = 4, size = 'small' }: TagBadgesProps) {
  if (!tags || tags.length === 0) return null;
  const shown = tags.slice(0, max);
  const rest = tags.slice(max);
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
      {shown.map((t) => (
        <Tag
          key={t.tagCode}
          color={t.color || undefined}
          style={{ marginInlineEnd: 0, fontSize: size === 'small' ? 11 : 12, lineHeight: '18px' }}
        >
          {t.tagName}
        </Tag>
      ))}
      {rest.length > 0 && (
        <Tooltip title={rest.map((t) => t.tagName).join('、')}>
          <Tag style={{ marginInlineEnd: 0 }}>+{rest.length}</Tag>
        </Tooltip>
      )}
    </span>
  );
}

export default TagBadges;
