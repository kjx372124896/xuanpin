import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Modal, Space, Typography, message } from "antd";
import { api, errorMessage } from "../api";

interface KeywordSettings { keywords: string[] }

export function ProductFilterKeywordsModal({ userId, onClose, onSaved, platform = "taobao" }: {
  userId: string;
  platform?: "taobao" | "douyin";
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const isDouyin = platform === "douyin";
  const endpoint = isDouyin ? "/douyin-products/filter-keywords" : "/products/filter-keywords";
  const queryKey = [isDouyin ? "douyin-filter-keywords" : "product-filter-keywords", userId];
  const settings = useQuery({
    queryKey,
    queryFn: async ({ signal }) => (await api.get<KeywordSettings>(endpoint, { signal })).data,
    refetchOnWindowFocus: false,
  });
  const text = draft ?? settings.data?.keywords.join("\n") ?? "";
  const keywords = text.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);

  async function save() {
    setSaving(true);
    try {
      const { data } = await api.put<KeywordSettings>(endpoint, { keywords });
      queryClient.setQueryData(queryKey, data);
      await onSaved();
      message.success("过滤关键词已保存");
      onClose();
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="过滤关键词" open onCancel={onClose} onOk={() => void save()} okText="保存并应用" cancelText="取消"
      confirmLoading={saving} okButtonProps={{ disabled: !settings.isSuccess }}
      cancelButtonProps={{ disabled: saving }} closable={!saving} maskClosable={!saving} keyboard={!saving}>
      <Space orientation="vertical" size={16} style={{ width: "100%" }}>
        <Typography.Paragraph style={{ marginBottom: 0 }}>
          每行一个关键词，可直接新增、修改或删除。商品名称包含任意关键词即进入“屏蔽品”，英文不区分大小写。
          {isDouyin ? "规则仅对当前账号的抖音商品生效。" : "规则仅对当前账号生效，新品流量和交易增速共用。"}
        </Typography.Paragraph>
        {settings.isError ? (
          <Alert type="error" title="关键词加载失败" action={<Button size="small" onClick={() => void settings.refetch()}>重试</Button>} />
        ) : (
          <Input.TextArea aria-label="过滤关键词，每行一个" value={text} onChange={(event) => setDraft(event.target.value)}
            disabled={!settings.isSuccess || saving} rows={10} placeholder={"例如：\n手机壳\n宠物\n配件"} />
        )}
        <Typography.Text type="secondary">
          已填写 {keywords.length} 个关键词，数量不限，每个最多100个字符。清空后保存即可取消全部屏蔽。
        </Typography.Text>
      </Space>
    </Modal>
  );
}
