import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Modal, Select, Space, Typography, message } from "antd";
import { api, errorMessage } from "../api";

interface Assignee { id: string; name: string; username: string; department: string | null }

export function DouyinFavoriteAssignmentModal({ product, userId, onClose, onSaved }: {
  product: { productId: string; productName: string; isFavorited: boolean };
  userId: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const assignees = useQuery({
    queryKey: ["douyin-favorite-assignees", userId],
    queryFn: async ({ signal }) => (await api.get<Assignee[]>("/douyin-products/favorite-assignees", { signal })).data,
  });
  const options = (assignees.data ?? []).filter((person) => person.id !== userId).map((person) => ({
    value: person.id,
    label: `${person.name} · ${person.username}${person.department ? ` · ${person.department}` : ""}`,
  }));

  async function save() {
    if (saving || !selectedUserIds.length) return;
    setSaving(true);
    try {
      const productPath = `/douyin-products/${encodeURIComponent(product.productId)}`;
      await api.post(`${productPath}/favorite-assignments`, { userIds: selectedUserIds });
      await onSaved();
      message.success(`已分配给 ${selectedUserIds.length} 人，已有收藏会保留`);
      onClose();
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="分配抖音商品收藏" open onCancel={onClose} closable={!saving} maskClosable={!saving} keyboard={!saving}
      footer={<Space wrap>
        <Button disabled={saving} onClick={onClose}>取消</Button>
        <Button type="primary" loading={saving} disabled={!assignees.isSuccess || !selectedUserIds.length} onClick={() => void save()}>确认分配</Button>
      </Space>}>
      <Space orientation="vertical" size={16} style={{ width: "100%" }}>
        <div>
          <Typography.Paragraph strong style={{ marginBottom: 4 }}>{product.productName}</Typography.Paragraph>
          <Typography.Text type="secondary">商品ID：{product.productId}</Typography.Text>
        </div>
        <Typography.Paragraph style={{ marginBottom: 0 }}>
          选择一名或多名其他在职人员，将商品加入其抖音选品收藏。已有收藏会保留，自己的收藏可通过列表中的星标单独操作。
        </Typography.Paragraph>
        {assignees.isError ? (
          <Alert type="error" title="人员列表加载失败" action={<Button size="small" onClick={() => void assignees.refetch()}>重试</Button>} />
        ) : (
          <div>
            <label htmlFor="douyin-favorite-assignees">收藏人员</label>
            <Select id="douyin-favorite-assignees" aria-label="收藏人员" mode="multiple" showSearch optionFilterProp="label"
              placeholder="搜索姓名、账号或部门，可多选" style={{ width: "100%", marginTop: 8 }}
              value={selectedUserIds} onChange={setSelectedUserIds} options={options}
              loading={assignees.isLoading} disabled={!assignees.isSuccess || saving} maxTagCount="responsive"
              notFoundContent="暂无可选择的在职人员" />
          </div>
        )}
        <Typography.Text type="secondary">抖音商品收藏与淘宝商品收藏完全独立。</Typography.Text>
      </Space>
    </Modal>
  );
}
