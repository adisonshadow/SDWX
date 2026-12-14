/**
 * 物料主数据列定义
 */
import type { ProColumns } from '@ant-design/pro-components';
import { Tag } from 'antd';
import { TagBadges } from '@/components/material/TagBadges';

export const MATERIAL_ROLE_LABEL: Record<string, string> = {
  ROOT: '维修主体',
  ASSEMBLY: '部件',
  PART: '零件',
};

export const MATERIAL_ROLE_OPTIONS = [
  { label: '维修主体', value: 'ROOT' },
  { label: '部件', value: 'ASSEMBLY' },
  { label: '零件', value: 'PART' },
];

export const materialColumns: ProColumns<Record<string, any>>[] = [
  {
    title: '物料编码',
    dataIndex: 'materialNo',
    width: 180,
    copyable: true,
    ellipsis: true,
  },
  {
    title: '名称',
    dataIndex: 'name',
    width: 200,
    ellipsis: true,
  },
  {
    title: '规格 / 型号',
    dataIndex: 'spec',
    width: 150,
    hideInSearch: true,
    ellipsis: true,
    render: (_, r) => [r.spec, r.modelNo].filter(Boolean).join(' / ') || '—',
  },
  {
    title: '行业统一编码',
    dataIndex: 'industryCode',
    width: 150,
    hideInSearch: true,
    ellipsis: true,
    render: (_, r) => r.industryCode || '—',
  },
  {
    title: '生产单位',
    dataIndex: 'manufacturer',
    width: 150,
    hideInSearch: true,
    ellipsis: true,
    render: (_, r) => r.manufacturer || '—',
  },
  {
    title: '单位',
    dataIndex: 'unit',
    width: 70,
    hideInSearch: true,
    render: (_, r) => r.unit || '—',
  },
  {
    title: '结构角色',
    dataIndex: 'role',
    width: 100,
    valueType: 'select',
    fieldProps: { options: MATERIAL_ROLE_OPTIONS, allowClear: true },
    render: (_, r) => (
      <Tag color={r.role === 'ROOT' ? 'blue' : r.role === 'ASSEMBLY' ? 'geekblue' : 'cyan'}>
        {MATERIAL_ROLE_LABEL[r.role] ?? r.role ?? '—'}
      </Tag>
    ),
  },
  {
    title: '标签',
    dataIndex: 'tags',
    width: 260,
    hideInSearch: true,
    render: (_, r) => <TagBadges tags={r.tags} max={4} />,
  },
  {
    title: '被引用',
    dataIndex: 'refCount',
    width: 130,
    hideInSearch: true,
    render: (_, r) => (
      <span>
        BOM {r.refCount?.bomNodes ?? 0} · 工序 {r.refCount?.operations ?? 0}
      </span>
    ),
  },
  {
    title: '状态',
    dataIndex: 'enabled',
    width: 80,
    valueType: 'select',
    fieldProps: {
      options: [
        { label: '启用', value: 'true' },
        { label: '停用', value: 'false' },
      ],
      allowClear: true,
    },
    render: (_, r) =>
      r.enabled === false ? <Tag color="red">停用</Tag> : <Tag color="green">启用</Tag>,
  },
  {
    title: '备注',
    dataIndex: 'remark',
    ellipsis: true,
    hideInSearch: true,
    hideInTable: true,
  },
];
