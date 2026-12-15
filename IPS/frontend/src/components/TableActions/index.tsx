import { Button, Space, Tooltip } from 'antd';
import type { ButtonProps } from 'antd';
import type { ReactNode } from 'react';
import type { ProColumns } from '@ant-design/pro-components';

/** 操作列通用配置 [规范 1.3]：固定右侧、水平居中 */
export const TABLE_ACTION_COLUMN_BASE = {
  title: '操作',
  valueType: 'option' as const,
  fixed: 'right' as const,
  align: 'center' as const,
};

export function TableActions({ children }: { children: ReactNode }) {
  return (
    <Space size={4} style={{ width: '100%', justifyContent: 'center' }}>
      {children}
    </Space>
  );
}

type TableActionButtonProps = ButtonProps & {
  /** 可见文字（缺省同 title）；传 label/children 时 title 作为 Tooltip 说明 */
  title: string;
  label?: string;
};

export function TableActionButton({
  title,
  label,
  children,
  onClick,
  ...rest
}: TableActionButtonProps) {
  const text = label ?? children ?? title;
  const button = (
    <Button
      type="link"
      size="small"
      onClick={(e) => {
        e.stopPropagation();
        onClick?.(e);
      }}
      {...rest}
    >
      {text}
    </Button>
  );
  // 统一「icon + 文字」：文字与 title 一致时不额外包 Tooltip（与工厂令号操作列一致）
  return title && title !== text ? <Tooltip title={title}>{button}</Tooltip> : button;
}

/** ProTable 操作列基础类型 */
export type TableActionColumn<T> = ProColumns<T>;
