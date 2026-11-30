import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Modal, Select, Space, Typography, message } from "antd";
import type { ProductListItem } from "@selection/shared";
import { api, errorMessage } from "../api";

interface Assignee { id: string; name: string; username: string; department: string | null }

export function ProductFavoriteAssignmentModal({ product, userId, onClose, onSaved }: {
  product: ProductListItem;
  userId: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const assignees = useQuery({
    queryKey: ["product-favorite-assignees", userId],
    queryFn: async ({ signal }) => (await api.get<Assignee[]>("/products/favorite-assignees", { signal })).data,
  });
  const options = (assignees.data ?? []).map((person) => ({
    value: person.id,
    label: `${person.name}${person.id === userId ? "（我）" : ""} · ${person.username}${person.department ? ` · ${person.department}` : ""}`,
  }));

  async function save(removeOwn = false) {
    if (saving || (!removeOwn && !selectedUserIds.length)) return;
    setSaving(true);
    try {
      const productPath = `/products/${encodeURIComponent(product.productId)}`;
      if (removeOwn) {
        await api.delete(`${productPath}/favorite`);
      } else {
        await api.post(`${productPath}/favorite-assignments`, { userIds: selectedUserIds });
      }
      await onSaved();
      message.success(removeOwn ? "已取消我的收藏" : `已分配给 ${selectedUserIds.length} 人，已有收藏会保留`);
      onClose();
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="分配收藏" open onCancel={onClose} closable={!saving} maskClosable={!saving} keyboard={!saving}
      footer={<Space wrap>
        {product.isFavorited && <Button danger disabled={saving} onClick={() => void save(true)}>取消我的收藏</Button>}
        <Button disabled={saving} onClick={onClose}>取消</Button>
        <Button type="primary" loading={saving} disabled={!assignees.isSuccess || !selectedUserIds.length} onClick={() => void save()}>确认分配</Button>
      </Space>}>
      <Space orientation="vertical" size={16} style={{ width: "100%" }}>
        <div>
          <Typography.Paragraph strong style={{ marginBottom: 4 }}>{product.productName}</Typography.Paragraph>
          <Typography.Text type="secondary">商品ID：{product.productId}</Typography.Text>
        </div>
        <Typography.Paragraph style={{ marginBottom: 0 }}>
          选择一名或多名人员，将商品加入其收藏。已有收藏会保留，也可以选择自己。
        </Typography.Paragraph>
        {assignees.isError ? (
          <Alert type="error" title="人员列表加载失败" action={<Button size="small" onClick={() => void assignees.refetch()}>重试</Button>} />
        ) : (
          <div>
            <label htmlFor="favorite-assignees">收藏人员</label>
            <Select id="favorite-assignees" aria-label="收藏人员" mode="multiple" showSearch optionFilterProp="label"
              placeholder="搜索姓名、账号或部门，可多选" style={{ width: "100%", marginTop: 8 }}
              value={selectedUserIds} onChange={setSelectedUserIds} options={options}
              loading={assignees.isLoading} disabled={!assignees.isSuccess || saving} maxTagCount="responsive"
              notFoundContent="暂无可选择的在职人员" />
          </div>
        )}
        <Typography.Text type="secondary">仅可分配给在职且账号启用的人员。</Typography.Text>
      </Space>
    </Modal>
  );
}
