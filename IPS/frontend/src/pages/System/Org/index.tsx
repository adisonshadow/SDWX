import { useCallback, useEffect, useMemo, useState } from 'react';
import { PageContainer } from '@ant-design/pro-components';
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Select,
  Table,
  Tabs,
  Tag,
  Tree,
  TreeSelect,
  message,
} from 'antd';
import type { TableProps } from 'antd';
import {
  CopyOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import {
  createSystemUser,
  createSystemDepartment,
  getSystemDepartments,
  getSystemRoles,
  getSystemUsers,
  updateSystemDepartment,
  updateSystemUser,
  type SystemDepartmentNode,
} from '@/services/system';

const ALL_ORGS_KEY = '__ALL__';

function flattenDepartments(nodes: SystemDepartmentNode[]): SystemDepartmentNode[] {
  return nodes.flatMap((node) => [node, ...flattenDepartments(node.children || [])]);
}

function collectDepartmentIds(nodes: SystemDepartmentNode[]): string[] {
  return flattenDepartments(nodes).map((node) => node.department_id);
}

function buildOrgTreeData(nodes: SystemDepartmentNode[]): any[] {
  return nodes.map((node) => ({
    title: node.is_observer ? `${node.name}（观察者）` : node.name,
    key: node.department_id,
    children: buildOrgTreeData(node.children || []),
  }));
}

function buildDepartmentSelectTree(nodes: SystemDepartmentNode[]): any[] {
  return nodes.flatMap((node) => {
    if (node.is_observer) return [];
    return [{
      title: node.name,
      value: node.department_id,
      children: buildDepartmentSelectTree(node.children || []),
    }];
  });
}

function buildParentTree(nodes: SystemDepartmentNode[], excludeId: string): any[] {
  return nodes.flatMap((node) => {
    if (node.department_id === excludeId || node.is_observer) return [];
    return [{
      title: node.name,
      value: node.department_id,
      children: buildParentTree(node.children || [], excludeId),
    }];
  });
}

function isSuperAdminUser(record: any): boolean {
  const codes = [
    ...(Array.isArray(record?.role_codes) ? record.role_codes : []),
    ...(Array.isArray(record?.roles) ? record.roles.map((role: any) => role?.code) : []),
    ...(Array.isArray(record?.effective_roles) ? record.effective_roles.map((role: any) => role?.code) : []),
  ];
  return codes.some((code) => String(code || '').toUpperCase() === 'SUPER_ADMIN');
}

function getUserRoles(record: any): Array<{ role_id?: string; code?: string; role_name?: string }> {
  if (Array.isArray(record?.effective_roles)) return record.effective_roles;
  if (Array.isArray(record?.roles)) return record.roles;
  if (Array.isArray(record?.Roles)) return record.Roles;
  return [];
}

export default function SystemOrgPage() {
  const [users, setUsers] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [departments, setDepartments] = useState<SystemDepartmentNode[]>([]);
  const [selectedOrgKey, setSelectedOrgKey] = useState<string>(ALL_ORGS_KEY);
  const [expandedKeys, setExpandedKeys] = useState<string[]>([ALL_ORGS_KEY]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [orgError, setOrgError] = useState<string | null>(null);
  const [orgModal, setOrgModal] = useState<
    { mode: 'edit'; node: SystemDepartmentNode } | { mode: 'create'; parent: SystemDepartmentNode } | null
  >(null);
  const [orgSaving, setOrgSaving] = useState(false);
  const [orgForm] = Form.useForm();
  const [userModalMode, setUserModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingUser, setEditingUser] = useState<any | null>(null);
  const [userSaving, setUserSaving] = useState(false);
  const [userForm] = Form.useForm();
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [generatedPassword, setGeneratedPassword] = useState('');
  const [messageApi, contextHolder] = message.useMessage();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setOrgError(null);

    const [usersResult, rolesResult, departmentsResult] = await Promise.allSettled([
      getSystemUsers(),
      getSystemRoles(),
      getSystemDepartments(),
    ]);

    if (usersResult.status === 'fulfilled') {
      setUsers(usersResult.value.items || []);
    } else {
      setError((usersResult.reason as Error)?.message || '读取用户失败');
    }
    if (rolesResult.status === 'fulfilled') {
      setRoles(rolesResult.value.items || []);
    } else if (usersResult.status === 'fulfilled') {
      setError((rolesResult.reason as Error)?.message || '读取角色失败');
    }
    if (departmentsResult.status === 'fulfilled') {
      const items = departmentsResult.value.items || [];
      setDepartments(items);
      setExpandedKeys([ALL_ORGS_KEY, ...collectDepartmentIds(items)]);
    } else {
      setOrgError((departmentsResult.reason as Error)?.message || '读取组织架构失败');
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const flatDepartments = useMemo(() => flattenDepartments(departments), [departments]);
  const departmentById = useMemo(() => {
    const map = new Map<string, SystemDepartmentNode>();
    for (const node of flatDepartments) map.set(String(node.department_id), node);
    return map;
  }, [flatDepartments]);
  const departmentNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of flatDepartments) map.set(String(node.department_id), node.name);
    return map;
  }, [flatDepartments]);

  const selectedDepartment = selectedOrgKey === ALL_ORGS_KEY
    ? null
    : departmentById.get(selectedOrgKey) || null;
  const isObserverSelected = Boolean(selectedDepartment?.is_observer);

  const filteredUsers = useMemo(() => {
    if (!selectedDepartment) return users;
    const allowed = new Set(collectDepartmentIds([selectedDepartment]));
    return users.filter((user) => allowed.has(String(user.department_id || '')));
  }, [selectedDepartment, users]);

  const orgTreeData = useMemo(() => ([
    {
      title: '全部',
      key: ALL_ORGS_KEY,
      children: buildOrgTreeData(departments),
    },
  ]), [departments]);

  const departmentSelectTree = useMemo(
    () => buildDepartmentSelectTree(departments),
    [departments],
  );

  const parentTreeData = useMemo(
    () => (orgModal?.mode === 'edit'
      ? buildParentTree(departments, orgModal.node.department_id)
      : []),
    [departments, orgModal],
  );

  const roleOptions = useMemo(
    () => roles.map((role) => ({
      label: `${role.role_name || role.code}（${role.code}）`,
      value: role.role_id,
    })),
    [roles],
  );
  const boundRoleCodes = useMemo(
    () => new Set(roles.map((role) => String(role.code || '')).filter(Boolean)),
    [roles],
  );

  const isPcsOrgUser = (record: any): boolean => (
    Boolean(record?.department_id) && departmentNameById.has(String(record.department_id))
  );

  const openEditOrg = (node: SystemDepartmentNode) => {
    setOrgModal({ mode: 'edit', node });
    orgForm.resetFields();
    orgForm.setFieldsValue({
      name: node.name,
      status: node.status || 'ACTIVE',
      parent_id: node.parent_id || undefined,
      description: node.description || '',
    });
  };

  const openCreateOrg = (parent: SystemDepartmentNode) => {
    setOrgModal({ mode: 'create', parent });
    orgForm.resetFields();
    orgForm.setFieldsValue({ status: 'ACTIVE' });
  };

  const handleOrgSubmit = async () => {
    if (!orgModal) return;
    try {
      const values = await orgForm.validateFields();
      setOrgSaving(true);
      if (orgModal.mode === 'create') {
        await createSystemDepartment({
          parent_id: orgModal.parent.department_id,
          name: values.name,
          status: values.status,
          description: values.description || '',
        });
        messageApi.success('下一级组织已创建');
      } else {
        await updateSystemDepartment(orgModal.node.department_id, {
          name: values.name,
          status: values.status,
          description: values.description || '',
          ...(orgModal.node.is_bound_root ? {} : { parent_id: values.parent_id || null }),
        });
        messageApi.success('组织已更新');
      }
      setOrgModal(null);
      await load();
    } catch (e) {
      if ((e as { errorFields?: unknown })?.errorFields) return;
      messageApi.error((e as Error)?.message || '组织保存失败');
    } finally {
      setOrgSaving(false);
    }
  };

  const openCreateUser = () => {
    setEditingUser(null);
    setUserModalMode('create');
    userForm.resetFields();
    userForm.setFieldsValue({
      status: 'ACTIVE',
      department_id: selectedDepartment && !isObserverSelected
        ? selectedDepartment.department_id
        : undefined,
      role_ids: [],
    });
  };

  const openEditUser = (user: any) => {
    setEditingUser(user);
    setUserModalMode('edit');
    userForm.resetFields();
    userForm.setFieldsValue({
      username: user.username,
      name: user.name,
      email: user.email || '',
      phone: user.phone || '',
      status: user.status || 'ACTIVE',
      department_id: user.department_id || undefined,
      role_ids: getUserRoles(user)
        .filter((role) => role.code && boundRoleCodes.has(String(role.code)))
        .map((role) => role.role_id)
        .filter(Boolean),
    });
  };

  const handleUserSubmit = async () => {
    if (!userModalMode) return;
    try {
      const values = await userForm.validateFields();
      setUserSaving(true);
      if (userModalMode === 'create') {
        const result = await createSystemUser({
          username: values.username,
          name: values.name,
          department_id: values.department_id,
          role_ids: values.role_ids,
          email: values.email || null,
          phone: values.phone || null,
        });
        setGeneratedPassword(result.password);
        setPasswordModalOpen(true);
      } else if (editingUser?.user_id) {
        await updateSystemUser(editingUser.user_id, {
          name: values.name,
          department_id: values.department_id,
          role_ids: values.role_ids,
          email: values.email || null,
          phone: values.phone || null,
          status: values.status,
        });
        messageApi.success('用户已更新');
      }
      setUserModalMode(null);
      setEditingUser(null);
      await load();
    } catch (e) {
      if ((e as { errorFields?: unknown })?.errorFields) return;
      messageApi.error((e as Error)?.message || '用户保存失败');
    } finally {
      setUserSaving(false);
    }
  };

  const copyPassword = async () => {
    try {
      await navigator.clipboard.writeText(generatedPassword);
      messageApi.success('密码已复制');
    } catch {
      messageApi.error('复制失败，请手动选择密码复制');
    }
  };

  const userColumns: TableProps<any>['columns'] = [
    { title: '用户名', dataIndex: 'username', key: 'username', width: 90 },
    { title: '姓名', dataIndex: 'name', key: 'name', width: 80, render: (v) => v || '—' },
    {
      title: '所属部门',
      dataIndex: 'department_id',
      key: 'department_id',
      width: 150,
      render: (value: string, record: any) => {
        if (isSuperAdminUser(record)) return <Tag color="blue">超级管理员（免组织限制）</Tag>;
        if (!value) return '—';
        return departmentNameById.get(String(value)) || <Tag color="orange">非本应用组织</Tag>;
      },
    },
    {
      title: '角色',
      key: 'roles',
      width: 160,
      render: (_value, record: any) => {
        const codes = getUserRoles(record)
          .map((role) => role.code)
          .filter((code): code is string => typeof code === 'string' && boundRoleCodes.has(code));
        if (!codes.length && isSuperAdminUser(record)) {
          return <Tag color="blue">SUPER_ADMIN</Tag>;
        }
        if (!codes.length) return '—';
        return codes.map((code: string) => <Tag key={code} color="cyan">{code}</Tag>);
      },
    },
    { title: '手机', dataIndex: 'phone', key: 'phone', width: 110, render: (v) => v || '—' },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 70,
      render: (v) => <Tag color={v === 'ACTIVE' ? 'green' : 'red'}>{v || '—'}</Tag>,
    },
    {
          title: '操作',
          key: 'action',
          width: 88,
      render: (_value, record: any) => (
        isPcsOrgUser(record) && !isSuperAdminUser(record) ? (
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => openEditUser(record)}
          >
            编辑
          </Button>
        ) : (
          <span title="非本应用组织，IPS 不可编辑" style={{ color: 'rgba(0,0,0,0.45)' }}>—</span>
        )
      ),
    },
  ];

  return (
    <PageContainer
      title="组织与用户"
      extra={
        <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
          刷新
        </Button>
      }
    >
      {contextHolder}
      {error ? <Alert type="error" showIcon title="组织数据加载失败" description={error} style={{ marginBottom: 16 }} /> : null}
      <Card className="panel-card">
          <Tabs
            defaultActiveKey={new URLSearchParams(window.location.search).get('tab') || 'org-users'}
          items={[
            {
              key: 'org-users',
              label: '组织与用户',
              children: (
                <>
                  {orgError ? (
                    <Alert
                      type="error"
                      showIcon
                      title="组织架构加载失败"
                      description={orgError}
                      style={{ marginBottom: 16 }}
                    />
                  ) : null}
                  <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
                    <Card
                      size="small"
                      title="组织架构"
                      style={{ width: 300, flex: '0 0 300px' }}
                      styles={{ body: { padding: 12 } }}
                    >
                      <Tree
                        blockNode
                        showLine
                        treeData={orgTreeData}
                        expandedKeys={expandedKeys}
                        selectedKeys={[selectedOrgKey]}
                        onExpand={(keys) => setExpandedKeys(keys.map(String))}
                        onSelect={(keys) => {
                          const key = keys.length ? String(keys[0]) : ALL_ORGS_KEY;
                          setSelectedOrgKey(key);
                        }}
                      />
                      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                        <Button
                          size="small"
                          icon={<PlusOutlined />}
                          disabled={!selectedDepartment || isObserverSelected}
                          onClick={() => selectedDepartment && openCreateOrg(selectedDepartment)}
                        >
                          新增下级
                        </Button>
                        <Button
                          size="small"
                          icon={<EditOutlined />}
                          disabled={!selectedDepartment || isObserverSelected}
                          onClick={() => selectedDepartment && openEditOrg(selectedDepartment)}
                        >
                          编辑
                        </Button>
                      </div>
                    </Card>

                    <Card
                      size="small"
                      style={{ flex: 1, minWidth: 0 }}
                      title={(
                        <span>
                          用户 <Tag>{filteredUsers.length}</Tag>
                          <span style={{ color: 'rgba(0,0,0,0.45)', fontWeight: 400 }}>
                            {selectedDepartment ? selectedDepartment.name : '全部'}
                          </span>
                        </span>
                      )}
                      extra={(
                        <Button
                          type="primary"
                          size="small"
                          icon={<PlusOutlined />}
                          disabled={isObserverSelected}
                          onClick={openCreateUser}
                        >
                          添加人员
                        </Button>
                      )}
                    >
                      {isObserverSelected ? (
                        <Alert
                          type="info"
                          showIcon
                          title="观察者组织不展示人员明细"
                          description="观察者组织由 EADAF 管理，IPS 只显示该组织这一层，不能查看/编辑其人员。"
                          style={{ marginBottom: 12 }}
                        />
                      ) : null}
                      <Table
                        rowKey="user_id"
                        size="middle"
                        loading={loading}
                        dataSource={filteredUsers}
                        columns={userColumns}
                        pagination={{ pageSize: 10, showSizeChanger: false }}
                        scroll={{ x: 'max-content' }}
                        locale={{ emptyText: isObserverSelected ? '观察者组织不展示人员' : '暂无用户' }}
                      />
                    </Card>
                  </div>
                </>
              ),
            },
            {
              key: 'roles',
              label: `角色 (${roles.length})`,
              children: (
                <>
                  {!roles.length ? (
                    <Alert
                      type="warning"
                      showIcon
                      title="本应用尚未绑定角色"
                      description="请先在 EADAF 应用编辑页的「可绑定角色」中勾选 IPS 角色（或执行 org:setup --apply），这里才会出现可分配角色。"
                      style={{ marginBottom: 12 }}
                    />
                  ) : null}
                  <Table
                    rowKey="role_id"
                    size="middle"
                    loading={loading}
                    dataSource={roles}
                    pagination={false}
                    columns={[
                      { title: '角色名', dataIndex: 'role_name', key: 'role_name' },
                      { title: '角色码', dataIndex: 'code', key: 'code', render: (v) => <Tag color="cyan">{v}</Tag> },
                      { title: '状态', dataIndex: 'status', key: 'status', render: (v) => <Tag>{v}</Tag> },
                      { title: '描述', dataIndex: 'description', key: 'description', render: (v) => v || '—' },
                    ]}
                  />
                </>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        open={Boolean(orgModal)}
        forceRender
        title={orgModal?.mode === 'create'
          ? `新增下一级组织 · ${orgModal.parent.name}`
          : (orgModal?.mode === 'edit' ? `编辑组织 · ${orgModal.node.name}` : '组织')}
        onCancel={() => setOrgModal(null)}
        onOk={() => void handleOrgSubmit()}
        confirmLoading={orgSaving}
        okText={orgModal?.mode === 'create' ? '创建' : '保存'}
        cancelText="取消"
      >
        <Form form={orgForm} layout="vertical">
          {orgModal?.mode === 'create' ? (
            <Form.Item label="上级组织">
              <Input value={orgModal.parent.name} disabled />
            </Form.Item>
          ) : null}
          <Form.Item
            name="name"
            label="组织名称"
            rules={[
              { required: true, message: '请输入组织名称' },
              { max: 100, message: '组织名称最多 100 个字符' },
            ]}
          >
            <Input maxLength={100} placeholder="请输入组织名称" />
          </Form.Item>
          <Form.Item name="status" label="状态">
            <Select
              options={[
                { value: 'ACTIVE', label: '启用' },
                { value: 'DISABLED', label: '停用' },
              ]}
            />
          </Form.Item>
          {orgModal?.mode === 'edit' ? (
            <Form.Item
              name="parent_id"
              label="上级组织"
              tooltip={orgModal.node.is_bound_root
                ? '顶级组织由本应用绑定关系决定，不能修改上级组织'
                : '只能选择当前应用组织范围内的组织'}
            >
              <TreeSelect
                allowClear={false}
                disabled={orgModal.node.is_bound_root}
                treeData={parentTreeData}
                placeholder={orgModal.node.is_bound_root ? '该组织是本应用绑定的顶级组织' : '请选择上级组织'}
                treeDefaultExpandAll
                showSearch
                treeNodeFilterProp="title"
              />
            </Form.Item>
          ) : null}
          <Form.Item name="description" label="描述">
            <Input.TextArea rows={3} maxLength={500} placeholder="可选" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={userModalMode !== null}
        forceRender
        title={userModalMode === 'create' ? '添加人员' : '编辑用户'}
        onCancel={() => {
          setUserModalMode(null);
          setEditingUser(null);
        }}
        onOk={() => void handleUserSubmit()}
        confirmLoading={userSaving}
        okText={userModalMode === 'create' ? '创建' : '保存'}
        cancelText="取消"
      >
        <Form form={userForm} layout="vertical">
          <Form.Item
            name="username"
            label="用户名"
            rules={[
              { required: true, message: '请输入用户名' },
              { pattern: /^[a-zA-Z0-9_]{3,16}$/, message: '3-16 位字母、数字或下划线' },
            ]}
          >
            <Input
              disabled={userModalMode === 'edit'}
              maxLength={16}
              placeholder="例如：zhangsan"
            />
          </Form.Item>
          <Form.Item
            name="name"
            label="姓名"
            rules={[{ required: true, message: '请输入姓名' }, { max: 100 }]}
          >
            <Input maxLength={100} placeholder="请输入姓名" />
          </Form.Item>
          <Form.Item
            name="department_id"
            label="所属组织"
            rules={[{ required: true, message: '请选择所属组织' }]}
          >
            <TreeSelect
              treeData={departmentSelectTree}
              placeholder="请选择所属组织"
              treeDefaultExpandAll
              showSearch
              treeNodeFilterProp="title"
            />
          </Form.Item>
          <Form.Item
            name="role_ids"
            label="角色"
            rules={[{ required: true, message: '至少选择一个角色' }]}
          >
            <Select
              mode="multiple"
              allowClear
              placeholder={roleOptions.length ? '请选择角色' : '本应用尚未绑定角色'}
              options={roleOptions}
              disabled={!roleOptions.length}
            />
          </Form.Item>
          <Form.Item
            name="email"
            label="邮箱"
            rules={[{ type: 'email', message: '请输入有效的邮箱地址' }]}
          >
            <Input placeholder="可选" />
          </Form.Item>
          <Form.Item name="phone" label="手机">
            <Input placeholder="可选" />
          </Form.Item>
          {userModalMode === 'edit' ? (
            <Form.Item name="status" label="状态">
              <Select
                options={[
                  { value: 'ACTIVE', label: '启用' },
                  { value: 'DISABLED', label: '停用' },
                  { value: 'ARCHIVED', label: '归档' },
                ]}
              />
            </Form.Item>
          ) : (
            <Alert
              type="info"
              showIcon
              title="创建后自动生成 6 位临时密码"
              description="密码只展示一次，请复制并交给用户；用户首次登录后建议立即修改。"
            />
          )}
        </Form>
      </Modal>

      <Modal
        open={passwordModalOpen}
        title="用户创建成功"
        onCancel={() => setPasswordModalOpen(false)}
        footer={<Button onClick={() => setPasswordModalOpen(false)}>关闭</Button>}
      >
        <p>请记录以下临时密码：</p>
        <div style={{ display: 'flex', gap: 8 }}>
          <Input.Password value={generatedPassword} readOnly style={{ width: 220 }} />
          <Button icon={<CopyOutlined />} onClick={() => void copyPassword()}>复制</Button>
        </div>
        <p style={{ marginTop: 16, color: '#ff4d4f' }}>
          密码只展示一次，请妥善保管，建议用户首次登录后立即修改。
        </p>
      </Modal>
    </PageContainer>
  );
}
