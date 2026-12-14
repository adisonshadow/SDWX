/**
 * 通用设置（基础配置 → 通用设置）
 *
 * 配置由后端持久化（BFF 配置文件 `IPS/backend/data/app-settings.json`），所有客户端共用；
 * 前端不再把通用设置写到 localStorage（仅在首次进入时把旧的浏览器本地配置迁移到服务端）。
 */
import { useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { PageContainer } from '@ant-design/pro-components';
import { Button, Card, Input, InputNumber, Select, Space, Spin, Typography, Upload } from 'antd';
import { DeleteOutlined, SaveOutlined, UndoOutlined, UploadOutlined } from '@ant-design/icons';
import TitleWithHelp from '@/components/TitleWithHelp';
import { message } from '@/utils/antdAppApis';
import { getApiData, getApiErrorMessage, isApiSuccess } from '@/utils/apiResponse';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_LOGO_URL,
  GANTT_PAST_DAYS_MAX,
  GANTT_PAST_DAYS_MIN,
  LOGO_MAX_SIZE_MB,
  PREFIX_MAX_LENGTH,
  SYSTEM_NAME_MAX_LENGTH,
  getAppSettings,
  normalizePrefix,
  removeSystemLogo,
  resetAppSettings,
  saveAppSettings,
  uploadSystemLogo,
  type AppSettings,
} from '@/services/appSettings';
import { useBrandingStore } from '@/store/useBrandingStore';

const { Text } = Typography;

/** 旧版浏览器本地配置的存储键（迁移后删除） */
const LEGACY_STORAGE_KEY = 'ips.app.settings.v1';

function isYmd(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

export default function GeneralSettingsPage() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const setBranding = useBrandingStore((s) => s.setBranding);

  /** 设置同步到品牌 store（顶部导航/登录页即时生效） */
  const syncBranding = (next: AppSettings) => {
    setBranding({
      systemName: next.systemName || DEFAULT_APP_SETTINGS.systemName,
      logoUrl: next.logoUrl || DEFAULT_LOGO_URL,
    });
  };

  // 读取服务端配置；首次进入时把旧的浏览器本地配置迁移过去
  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      try {
        const res = await getAppSettings();
        let server = isApiSuccess(res)
          ? getApiData<AppSettings>(res) ?? DEFAULT_APP_SETTINGS
          : DEFAULT_APP_SETTINGS;

        const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
        if (legacyRaw) {
          try {
            const legacy = JSON.parse(legacyRaw) as Partial<AppSettings>;
            const merged: AppSettings = { ...server };
            if (
              legacy.ganttPastDays != null &&
              server.ganttPastDays === DEFAULT_APP_SETTINGS.ganttPastDays
            ) {
              merged.ganttPastDays = Number(legacy.ganttPastDays);
            }
            if (Array.isArray(legacy.holidayDates) && server.holidayDates.length === 0) {
              merged.holidayDates = legacy.holidayDates.filter(isYmd);
            }
            if (
              legacy.factoryOrderNoPrefix &&
              server.factoryOrderNoPrefix === DEFAULT_APP_SETTINGS.factoryOrderNoPrefix
            ) {
              merged.factoryOrderNoPrefix = legacy.factoryOrderNoPrefix;
            }
            if (
              legacy.workCardNoPrefix &&
              server.workCardNoPrefix === DEFAULT_APP_SETTINGS.workCardNoPrefix
            ) {
              merged.workCardNoPrefix = legacy.workCardNoPrefix;
            }
            const migrated = await saveAppSettings(merged);
            if (isApiSuccess(migrated)) {
              server = getApiData<AppSettings>(migrated) ?? merged;
              message.info('已将浏览器本地通用设置迁移到服务端');
            }
            localStorage.removeItem(LEGACY_STORAGE_KEY);
          } catch {
            // 旧配置损坏直接忽略
          }
        }

        if (active) {
          setSettings(server);
          syncBranding(server);
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const save = async () => {
    if (!settings.systemName.trim()) {
      message.warning('系统名称不能为空');
      return;
    }
    setSaving(true);
    try {
      const res = await saveAppSettings(settings);
      if (!isApiSuccess(res)) {
        message.error('保存失败，请确认后端服务可用');
        return;
      }
      const next = getApiData<AppSettings>(res) ?? settings;
      setSettings(next);
      syncBranding(next);
      message.success('通用设置已保存（服务端）');
    } catch (e) {
      message.error((e as Error)?.message || '保存失败，请确认后端服务可用');
    } finally {
      setSaving(false);
    }
  };

  const reset = async () => {
    setSaving(true);
    try {
      const res = await resetAppSettings();
      if (isApiSuccess(res)) {
        const next = getApiData<AppSettings>(res) ?? DEFAULT_APP_SETTINGS;
        setSettings(next);
        syncBranding(next);
        message.success('已恢复默认设置');
      }
    } catch (e) {
      message.error((e as Error)?.message || '恢复默认失败');
    } finally {
      setSaving(false);
    }
  };

  const handleLogoUpload = async (file: File) => {
    if (!file) return;
    if (file.size > LOGO_MAX_SIZE_MB * 1024 * 1024) {
      message.warning(`Logo 文件不能超过 ${LOGO_MAX_SIZE_MB}MB`);
      return;
    }
    setLogoBusy(true);
    try {
      const res = await uploadSystemLogo(file);
      if (!isApiSuccess(res)) {
        message.error(getApiErrorMessage(res, 'Logo 上传失败'));
        return;
      }
      const next = getApiData<AppSettings>(res);
      if (next) {
        setSettings(next);
        syncBranding(next);
        message.success('Logo 已更新并生效');
      }
    } catch (e) {
      message.error((e as Error)?.message || 'Logo 上传失败');
    } finally {
      setLogoBusy(false);
    }
  };

  const handleLogoRemove = async () => {
    setLogoBusy(true);
    try {
      const res = await removeSystemLogo();
      if (!isApiSuccess(res)) {
        message.error(getApiErrorMessage(res, '恢复默认 Logo 失败'));
        return;
      }
      const next = getApiData<AppSettings>(res);
      if (next) {
        setSettings(next);
        syncBranding(next);
        message.success('已恢复默认 Logo');
      }
    } catch (e) {
      message.error((e as Error)?.message || '恢复默认 Logo 失败');
    } finally {
      setLogoBusy(false);
    }
  };

  const factoryPrefix = normalizePrefix(
    settings.factoryOrderNoPrefix,
    DEFAULT_APP_SETTINGS.factoryOrderNoPrefix,
  );
  const workshopPrefix = normalizePrefix(
    settings.workshopOrderNoPrefix,
    DEFAULT_APP_SETTINGS.workshopOrderNoPrefix,
  );
  const workCardPrefix = normalizePrefix(
    settings.workCardNoPrefix,
    DEFAULT_APP_SETTINGS.workCardNoPrefix,
  );
  const factoryNoExample = `${factoryPrefix}${dayjs().format('YYYYMM')}-01`;
  const workshopNoExample = `${workshopPrefix}UL-${dayjs().format('YYYYMM')}-01`;
  const workCardNoExample = `${workCardPrefix}CH-${dayjs().format('YYYYMM')}-01-001`;

  return (
    <PageContainer pageHeaderRender={() => <></>}>
      <Spin spinning={loading}>
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          <Card
            title={
              <TitleWithHelp
                title="品牌与系统名称"
                help="系统名称显示在顶部导航、登录页与浏览器标题；Logo 用于顶部导航与登录页。Logo 支持 PNG/JPG/WebP/SVG（≤2MB），建议横向透明背景、高度约 32–40px。上传/移除 Logo 立即生效；系统名称修改后点击「保存」生效。"
              />
            }
            extra={
              <Space>
                <Button icon={<UndoOutlined />} loading={saving} onClick={() => void reset()}>
                  恢复默认
                </Button>
                <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={() => void save()}>
                  保存
                </Button>
              </Space>
            }
          >
            <div>
              <div style={{ marginBottom: 8 }}>系统名称</div>
              <Space size={12} align="center" wrap>
                <Input
                  value={settings.systemName}
                  maxLength={SYSTEM_NAME_MAX_LENGTH}
                  showCount
                  placeholder="例如：IPS 智能排产系统"
                  style={{ width: 360 }}
                  onChange={(event) =>
                    setSettings((prev) => ({ ...prev, systemName: event.target.value }))
                  }
                />
                <Text type="secondary">
                  显示在顶部导航、登录页与浏览器标题；最多 {SYSTEM_NAME_MAX_LENGTH} 个字符
                </Text>
              </Space>
            </div>
            <div style={{ marginTop: 18 }}>
              <div style={{ marginBottom: 8 }}>系统 Logo</div>
              <Space size={16} align="center" wrap>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    height: 64,
                    minWidth: 180,
                    padding: '6px 12px',
                    border: '1px solid #f0f0f0',
                    borderRadius: 8,
                    background: '#fff',
                  }}
                >
                  <img
                    key={settings.logoUrl ?? DEFAULT_LOGO_URL}
                    src={settings.logoUrl || DEFAULT_LOGO_URL}
                    alt="系统 Logo"
                    style={{ height: 48, maxWidth: 240, objectFit: 'contain' }}
                    onError={(event) => {
                      const img = event.currentTarget;
                      if (img.dataset.fallback !== '1') {
                        img.dataset.fallback = '1';
                        img.src = DEFAULT_LOGO_URL;
                      }
                    }}
                  />
                </div>
                <Space orientation="vertical" size={8}>
                  <Space>
                    <Upload
                      accept="image/png,image/jpeg,image/webp,image/svg+xml"
                      showUploadList={false}
                      beforeUpload={(file) => {
                        void handleLogoUpload(file as File);
                        return false;
                      }}
                    >
                      <Button icon={<UploadOutlined />} loading={logoBusy}>
                        上传 Logo
                      </Button>
                    </Upload>
                    <Button
                      icon={<DeleteOutlined />}
                      loading={logoBusy}
                      disabled={!settings.logoObjectId}
                      onClick={() => void handleLogoRemove()}
                    >
                      恢复默认 Logo
                    </Button>
                  </Space>
                  <Text type="secondary">
                    支持 PNG / JPG / WebP / SVG，≤{LOGO_MAX_SIZE_MB}MB；建议横向透明背景（高度约
                    32–40px）；上传/移除立即生效
                    {settings.logoFileName ? `；当前文件：${settings.logoFileName}` : '；当前为默认 Logo'}
                  </Text>
                </Space>
              </Space>
            </div>
          </Card>

          <Card
            title={
              <TitleWithHelp
                title="甘特图"
                help="排产甘特图默认从今天往前回看的天数。历史窗口内会显示已完成/已取消的令号与工卡；今天之后的已排产数据始终显示。"
              />
            }
            extra={
              <Space>
                <Button icon={<UndoOutlined />} loading={saving} onClick={() => void reset()}>
                  恢复默认
                </Button>
                <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={() => void save()}>
                  保存
                </Button>
              </Space>
            }
          >
            <Space size={12} align="center" wrap>
              <span>回看天数</span>
              <InputNumber
                min={GANTT_PAST_DAYS_MIN}
                max={GANTT_PAST_DAYS_MAX}
                value={settings.ganttPastDays}
                precision={0}
                addonAfter="天"
                style={{ width: 160 }}
                onChange={(value) =>
                  setSettings((prev) => ({
                    ...prev,
                    ganttPastDays: Number(value ?? DEFAULT_APP_SETTINGS.ganttPastDays),
                  }))
                }
              />
              <Text type="secondary">
                默认 {DEFAULT_APP_SETTINGS.ganttPastDays} 天，范围 {GANTT_PAST_DAYS_MIN}–
                {GANTT_PAST_DAYS_MAX} 天
              </Text>
            </Space>
            <div style={{ marginTop: 18 }}>
              <Space size={12} align="center" wrap>
                <span>节假日</span>
                <Select
                  mode="tags"
                  allowClear
                  style={{ minWidth: 420, maxWidth: 720 }}
                  placeholder="输入 YYYY-MM-DD 后回车，如 2026-10-01"
                  tokenSeparators={[',', ' ', '，']}
                  value={settings.holidayDates}
                  options={settings.holidayDates.map((date) => ({ value: date, label: date }))}
                  onChange={(values: string[]) => {
                    const invalid = values.filter((value) => !isYmd(value));
                    if (invalid.length) {
                      message.warning(`日期格式应为 YYYY-MM-DD，已忽略：${invalid.join('、')}`);
                    }
                    setSettings((prev) => ({
                      ...prev,
                      holidayDates: values.filter(isYmd),
                    }));
                  }}
                />
                <Text type="secondary">
                  共 {settings.holidayDates.length} 天；节假日整列置灰，仅甘特图展示用
                </Text>
              </Space>
            </div>
            <div style={{ marginTop: 12 }}>
              <Text type="secondary">
                甘特图从「今天 − 回看天数」开始画时间轴；今天列红色标记，周六/周日按排产规则置灰，这里维护的节假日也整列置灰。
              </Text>
            </div>
          </Card>

          <Card
            title={
              <TitleWithHelp
                title="编号规则"
                help="工厂令号、工卡编号的前缀。保存后对之后新建/投产的单据生效，已生成的编号不变；非例行工卡仍为 WC-NR-时间戳，不受工卡前缀影响。"
              />
            }
            extra={
              <Space>
                <Button icon={<UndoOutlined />} loading={saving} onClick={() => void reset()}>
                  恢复默认
                </Button>
                <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={() => void save()}>
                  保存
                </Button>
              </Space>
            }
          >
            <Space size={12} align="center" wrap>
              <span style={{ width: 96, display: 'inline-block' }}>工厂令号前缀</span>
              <Input
                value={settings.factoryOrderNoPrefix}
                maxLength={PREFIX_MAX_LENGTH}
                placeholder="FO-"
                style={{ width: 200 }}
                onChange={(event) =>
                  setSettings((prev) => ({
                    ...prev,
                    factoryOrderNoPrefix: event.target.value.toUpperCase(),
                  }))
                }
              />
              <Text type="secondary">
                编号规则：前缀 + YYYYMM + “-” + 2 位流水，如 {factoryNoExample}
              </Text>
            </Space>
            <div style={{ marginTop: 14 }}>
              <Space size={12} align="center" wrap>
                <span style={{ width: 96, display: 'inline-block' }}>车间令号前缀</span>
                <Input
                  value={settings.workshopOrderNoPrefix}
                  maxLength={PREFIX_MAX_LENGTH}
                  placeholder="WO-"
                  style={{ width: 200 }}
                  onChange={(event) =>
                    setSettings((prev) => ({
                      ...prev,
                      workshopOrderNoPrefix: event.target.value.toUpperCase(),
                    }))
                  }
                />
                <Text type="secondary">
                  编号规则：前缀 + 修理方式缩写 + YYYYMM + “-” + 2 位流水，如 {workshopNoExample}
                </Text>
              </Space>
            </div>
            <div style={{ marginTop: 14 }}>
              <Space size={12} align="center" wrap>
                <span style={{ width: 96, display: 'inline-block' }}>工卡编号前缀</span>
                <Input
                  value={settings.workCardNoPrefix}
                  maxLength={PREFIX_MAX_LENGTH}
                  placeholder="WC-"
                  style={{ width: 200 }}
                  onChange={(event) =>
                    setSettings((prev) => ({
                      ...prev,
                      workCardNoPrefix: event.target.value.toUpperCase(),
                    }))
                  }
                />
                <Text type="secondary">
                  编号规则：前缀 + 车间令号编码（去掉车间令号前缀）+ “-” + 3 位流水，如 {workCardNoExample}
                </Text>
              </Space>
            </div>
            <div style={{ marginTop: 12 }}>
              <Text type="secondary">
                工厂令号在「手工创建工厂令号」时按当前前缀 + 年月自动生成（本月已有最大流水 +1，可手动修改）；车间令号在令号投产、未填「令号编号」时自动生成（前缀
                + 修理方式缩写：大修 UL / 检修 CH / 检测 DE / 油封 OI / 排故 TR + 年月 + 2 位流水）；工卡编号在令号投产时按 BOP
                工序顺序生成，取「车间令号去掉车间令号前缀后的完整编码」+ 3 位流水（含修理方式与年月，跨修理方式不重号）。前缀允许大写字母 / 数字 / 连字符，最长 {PREFIX_MAX_LENGTH} 位，保存时自动补齐结尾 “-”。
              </Text>
            </div>
          </Card>
        </Space>
      </Spin>
    </PageContainer>
  );
}
