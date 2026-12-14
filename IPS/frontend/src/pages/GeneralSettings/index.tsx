/**
 * 通用设置（基础配置 → 通用设置）
 *
 * 配置由后端持久化（BFF 配置文件 `IPS/backend/data/app-settings.json`），所有客户端共用；
 * 前端不再把通用设置写到 localStorage（仅在首次进入时把旧的浏览器本地配置迁移到服务端）。
 */
import { useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { PageContainer } from '@ant-design/pro-components';
import {
  Button,
  Card,
  Checkbox,
  DatePicker,
  Input,
  InputNumber,
  Space,
  Spin,
  Typography,
  Upload,
} from 'antd';
import {
  DeleteOutlined,
  PlusOutlined,
  SaveOutlined,
  UndoOutlined,
  UploadOutlined,
} from '@ant-design/icons';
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
  type WeekendWorkPeriod,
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
        server = {
          ...DEFAULT_APP_SETTINGS,
          ...server,
          holidayDates: Array.isArray(server.holidayDates) ? server.holidayDates : [],
          weekendWorkPeriods: Array.isArray(server.weekendWorkPeriods)
            ? server.weekendWorkPeriods
            : [],
        };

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
    // 过滤完全空白的新增行；校验每个加班时段
    const periods = settings.weekendWorkPeriods.filter(
      (period) => period.startDate || period.endDate || period.saturday || period.sunday,
    );
    for (let i = 0; i < periods.length; i += 1) {
      const period = periods[i];
      if (!period.startDate) {
        message.warning(`第 ${i + 1} 个加班时段请选择开始日期`);
        return;
      }
      if (period.endDate && period.endDate < period.startDate) {
        message.warning(`第 ${i + 1} 个加班时段结束日期不能早于开始日期`);
        return;
      }
      if (!period.saturday && !period.sunday) {
        message.warning(`第 ${i + 1} 个加班时段请至少勾选周六或周日`);
        return;
      }
    }
    setSaving(true);
    try {
      const res = await saveAppSettings({
        ...settings,
        holidayDates: Array.from(new Set(settings.holidayDates.filter(isYmd))).sort(),
        weekendWorkPeriods: periods,
      });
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

  const updatePeriod = (index: number, patch: Partial<WeekendWorkPeriod>) => {
    setSettings((prev) => ({
      ...prev,
      weekendWorkPeriods: prev.weekendWorkPeriods.map((period, i) =>
        i === index ? { ...period, ...patch } : period,
      ),
    }));
  };

  const addPeriod = () => {
    setSettings((prev) => ({
      ...prev,
      weekendWorkPeriods: [
        ...prev.weekendWorkPeriods,
        { startDate: '', endDate: null, saturday: false, sunday: false },
      ],
    }));
  };

  const removePeriod = (index: number) => {
    setSettings((prev) => ({
      ...prev,
      weekendWorkPeriods: prev.weekendWorkPeriods.filter((_, i) => i !== index),
    }));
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
                title="假期与加班设置"
                help="这里维护不排产的节假日，以及厂内临时加班时段（时段内可把周六/周日按工作日处理）。设置会影响甘特图置灰、单台计划 WBS 排期/顺延与排产引擎跳日；改完请点「保存」。"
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
              <div style={{ marginBottom: 8 }}>节假日（不排产日期）</div>
              <Space size={12} align="center" wrap>
                <DatePicker
                  multiple
                  allowClear
                  value={settings.holidayDates.map((date) => dayjs(date))}
                  onChange={(dates) => {
                    const list = (dates ?? []).map((date) => date.format('YYYY-MM-DD'));
                    setSettings((prev) => ({
                      ...prev,
                      holidayDates: Array.from(new Set(list)).sort(),
                    }));
                  }}
                  placeholder="选择节假日（可多选，如国庆/春节放假）"
                  style={{ minWidth: 360, maxWidth: 720 }}
                />
                <Text type="secondary">
                  共 {settings.holidayDates.length} 天；节假日一律不排产（优先于加班时段），甘特图整列置灰
                </Text>
              </Space>
            </div>

            <div style={{ marginTop: 20 }}>
              <div style={{ marginBottom: 4 }}>后续加班时段（周六、周日按工作日）</div>
              <Text type="secondary">
                用于厂内临时加班：仅所选时段内、且勾选的周六/周日按工作日处理；周六、周日独立生效，默认都不勾选。结束日期留空表示从开始日期起长期生效；落在节假日的日期仍休息。
              </Text>
              <div style={{ marginTop: 10 }}>
                {settings.weekendWorkPeriods.length === 0 ? (
                  <Text type="secondary">
                    未设置加班时段（默认周六、周日均为休息日，与排产规则配置的全局开关一致）。
                  </Text>
                ) : (
                  settings.weekendWorkPeriods.map((period, index) => (
                    <div
                      key={index}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 10,
                        alignItems: 'center',
                        marginBottom: 8,
                      }}
                    >
                      <span style={{ width: 72, display: 'inline-block', color: 'rgba(0,0,0,0.65)' }}>
                        时段 {index + 1}
                      </span>
                      <DatePicker
                        value={period.startDate ? dayjs(period.startDate) : null}
                        onChange={(date) =>
                          updatePeriod(index, {
                            startDate: date ? date.format('YYYY-MM-DD') : '',
                          })
                        }
                        format="YYYY-MM-DD"
                        placeholder="开始日期"
                        style={{ width: 160 }}
                      />
                      <span style={{ color: 'rgba(0,0,0,0.45)' }}>至</span>
                      <DatePicker
                        value={period.endDate ? dayjs(period.endDate) : null}
                        onChange={(date) =>
                          updatePeriod(index, {
                            endDate: date ? date.format('YYYY-MM-DD') : null,
                          })
                        }
                        format="YYYY-MM-DD"
                        placeholder="结束日期（可留空=长期）"
                        style={{ width: 190 }}
                      />
                      <Checkbox
                        checked={period.saturday}
                        onChange={(event) =>
                          updatePeriod(index, { saturday: event.target.checked })
                        }
                      >
                        周六按工作日
                      </Checkbox>
                      <Checkbox
                        checked={period.sunday}
                        onChange={(event) =>
                          updatePeriod(index, { sunday: event.target.checked })
                        }
                      >
                        周日按工作日
                      </Checkbox>
                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        onClick={() => removePeriod(index)}
                      >
                        删除
                      </Button>
                    </div>
                  ))
                )}
                <Button icon={<PlusOutlined />} onClick={addPeriod} style={{ marginTop: 4 }}>
                  添加加班时段
                </Button>
              </div>
              <div style={{ marginTop: 10 }}>
                <Text type="secondary">
                  生效规则：节假日一律休息（优先）；周六/周日若命中全局排产规则开关（排产规则配置的「包含周六/包含周日」）或命中这里的加班时段，则按工作日处理；其余周末仍为休息日。保存后甘特图按新日历重新加载，WBS 顺延与排产引擎下次运行生效。
                </Text>
              </div>
            </div>
          </Card>

          <Card
            title={
              <TitleWithHelp
                title="甘特图"
                help="排产甘特图默认从今天往前回看的天数。历史窗口内会显示已完成/已取消的令号与工卡；今天之后的已排产数据始终显示。休息日由「假期与加班设置」与排产规则配置共同决定。"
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
            <div style={{ marginTop: 12 }}>
              <Text type="secondary">
                甘特图从「今天 − 回看天数」开始画时间轴；今天列红色标记，休息日（周末/节假日/加班时段覆盖）整列置灰；节假日与加班时段在「假期与加班设置」维护。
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
