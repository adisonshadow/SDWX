/** BOM 方案列定义 */
import type { ProColumns } from '@ant-design/pro-components';
import { Space, Tag, Typography } from 'antd';
import { VersionStatusTag } from '@/components/craft/VersionStatusTag';

export const bomSchemeColumns: ProColumns<Record<string, any>>[] = [
  {
    title: '方案编码',
    dataIndex: 'bomNo',
    width: 180,
    copyable: true,
    ellipsis: true,
    render: (_, r) => r.bomNo || '—',
  },
  {
    title: '方案名称',
    dataIndex: 'name',
    width: 220,
    ellipsis: true,
    hideInSearch: true,
    render: (_, r) => r.name || '—',
  },
  {
    title: '适用主体',
    dataIndex: 'rootMaterialLabel',
    width: 240,
    ellipsis: true,
    hideInSearch: true,
    render: (_, r) => (
      <Space size={4}>
        <Typography.Text code style={{ fontSize: 12 }}>
          {r.rootMaterialNo || '—'}
        </Typography.Text>
        <span>{r.rootMaterialName || ''}</span>
      </Space>
    ),
  },
  {
    title: '装备型号',
    dataIndex: 'productModel',
    width: 140,
  },
  {
    title: '版本',
    dataIndex: 'version',
    width: 70,
    hideInSearch: true,
    render: (_, r) => `v${r.version ?? 1}`,
  },
  {
    title: '状态',
    dataIndex: 'versionStatus',
    width: 100,
    valueType: 'select',
    fieldProps: {
      allowClear: true,
      options: [
        { label: '编制中', value: 'DRAFT' },
        { label: '已发布', value: 'PUBLISHED' },
        { label: '已作废', value: 'OBSOLETE' },
      ],
    },
    render: (_, r) => <VersionStatusTag status={r.versionStatus} />,
  },
  {
    title: '引用',
    dataIndex: 'refSummary',
    width: 120,
    hideInSearch: true,
    render: (_, r) =>
      r.refSummary ? (
        <Tag color="purple">{r.refSummary}</Tag>
      ) : (
        <span style={{ color: '#bfbfbf' }}>—</span>
      ),
  },
  {
    title: '备注',
    dataIndex: 'remark',
    ellipsis: true,
    hideInSearch: true,
    hideInTable: true,
  },
];
