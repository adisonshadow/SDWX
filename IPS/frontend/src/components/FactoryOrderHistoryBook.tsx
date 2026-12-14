/**
 * 工厂令号「质量履历本」文件上传 / 预览 / 下载。
 *
 * 口径：质量履历本是文件（PDF/图片/Word/Excel，≤20MB），不再是手填编号。
 * 上传得到 EADAF 对象存储 objectId，随 FactoryOrder.historyBookObjectId / historyBookFileName 保存；
 * 旧数据/外部系统同步的 historyBookNo（履历本编号）仅保留兼容，不在本表单修改。
 */
import { DownloadOutlined, EyeOutlined, PaperClipOutlined, UploadOutlined } from '@ant-design/icons';
import { Button, Form, Input, Space, Typography, Upload, message } from 'antd';
import type { FormInstance } from 'antd';
import { useState } from 'react';
import {
  fetchFactoryOrderHistoryBookBlob,
  uploadFactoryOrderHistoryBook,
} from '@/services/factoryOrders';
import { getApiErrorMessage } from '@/utils/apiResponse';

const { Text } = Typography;

const ACCEPT_EXTS = [
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
];
const ACCEPT_ATTR = ACCEPT_EXTS.join(',');
const MAX_SIZE = 20 * 1024 * 1024;

function extOf(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx).toLowerCase() : '';
}

/** 预览（新窗口）或下载 */
export async function openFactoryOrderHistoryBook(
  objectId: string,
  fileName: string | null | undefined,
  download = false,
): Promise<void> {
  const popup = download ? null : window.open('', '_blank');
  try {
    const blob = await fetchFactoryOrderHistoryBookBlob(objectId, fileName ?? undefined);
    const url = URL.createObjectURL(blob);
    if (download) {
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName || '质量履历本';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } else if (popup) {
      popup.location.href = url;
    } else {
      window.open(url, '_blank', 'noopener');
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    popup?.close();
    message.error(getApiErrorMessage(e, '质量履历本文件读取失败'));
  }
}

export interface HistoryBookFieldProps {
  form: FormInstance;
  disabled?: boolean;
  /** 旧版履历本编号（仅提示保留，不在页面修改） */
  legacyNo?: string | null;
}

/** 表单字段：质量履历本（上传/替换/预览/下载/移除） */
export function HistoryBookField({ form, disabled, legacyNo }: HistoryBookFieldProps) {
  const objectId = Form.useWatch('historyBookObjectId', form) as string | undefined;
  const fileName = Form.useWatch('historyBookFileName', form) as string | undefined;
  const [uploading, setUploading] = useState(false);

  const beforeUpload = async (file: File) => {
    const ext = extOf(file.name);
    if (!ACCEPT_EXTS.includes(ext)) {
      message.error('质量履历本仅支持 PDF / 图片 / Word / Excel 文件');
      return false;
    }
    if (file.size > MAX_SIZE) {
      message.error('质量履历本文件不能超过 20MB');
      return false;
    }
    setUploading(true);
    try {
      const res = await uploadFactoryOrderHistoryBook(file);
      form.setFieldsValue({
        historyBookObjectId: res.object_id,
        historyBookFileName: res.file_name || file.name,
      });
      message.success('质量履历本已上传，保存后生效');
    } catch (e) {
      message.error(getApiErrorMessage(e, '质量履历本上传失败'));
    } finally {
      setUploading(false);
    }
    return false;
  };

  return (
    <>
      <Form.Item name="historyBookObjectId" hidden>
        <Input />
      </Form.Item>
      <Form.Item name="historyBookFileName" hidden>
        <Input />
      </Form.Item>
      <Form.Item
        label="质量履历本"
        className="fo-col-full"
        extra={
          <span>
            上传质量履历本文件（PDF / 图片 / Word / Excel，≤20MB），支持预览、下载、替换/移除；保存后生效
            {legacyNo ? `；旧版履历本编号：${legacyNo}（仅保留兼容，不在页面修改）` : ''}
          </span>
        }
      >
        <Space direction="vertical" size={6} style={{ width: '100%' }}>
          <Upload
            accept={ACCEPT_ATTR}
            showUploadList={false}
            beforeUpload={beforeUpload}
            disabled={disabled || uploading}
          >
            <Button icon={<UploadOutlined />} loading={uploading} disabled={disabled}>
              {objectId ? '替换质量履历本' : '上传质量履历本'}
            </Button>
          </Upload>
          {objectId ? (
            <Space size={6} wrap>
              <PaperClipOutlined />
              <Text>{fileName || '已上传质量履历本'}</Text>
              <Button
                type="link"
                size="small"
                icon={<EyeOutlined />}
                onClick={() => void openFactoryOrderHistoryBook(objectId, fileName, false)}
              >
                预览
              </Button>
              <Button
                type="link"
                size="small"
                icon={<DownloadOutlined />}
                onClick={() => void openFactoryOrderHistoryBook(objectId, fileName, true)}
              >
                下载
              </Button>
              {!disabled ? (
                <Button
                  type="link"
                  size="small"
                  danger
                  onClick={() => form.setFieldsValue({ historyBookObjectId: '', historyBookFileName: '' })}
                >
                  移除
                </Button>
              ) : null}
            </Space>
          ) : null}
        </Space>
      </Form.Item>
    </>
  );
}

/** 列表单元：有文件显示「文件名 + 预览/下载」；旧数据回退显示履历本编号 */
export function HistoryBookCell({
  objectId,
  fileName,
  legacyNo,
}: {
  objectId?: string | null;
  fileName?: string | null;
  legacyNo?: string | null;
}) {
  if (!objectId) return legacyNo ? <Text type="secondary">{legacyNo}</Text> : <>—</>;
  return (
    <Space size={2} wrap>
      <Button
        type="link"
        size="small"
        icon={<EyeOutlined />}
        style={{ paddingInline: 0, maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis' }}
        title={fileName || '查看质量履历本'}
        onClick={() => void openFactoryOrderHistoryBook(objectId, fileName, false)}
      >
        {fileName || '查看文件'}
      </Button>
      <Button
        type="link"
        size="small"
        icon={<DownloadOutlined />}
        title="下载质量履历本"
        onClick={() => void openFactoryOrderHistoryBook(objectId, fileName, true)}
      />
    </Space>
  );
}

export default HistoryBookField;
