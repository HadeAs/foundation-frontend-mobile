export interface BoxStatistics {
  materialQuantity: number;
  orderNos: string[];
}

export function checkBoxStatistics({ materialQuantity, orderNos }: BoxStatistics) {
  if (!Number.isInteger(materialQuantity) || materialQuantity < 0 || materialQuantity > 2147483647 ||
      !Array.isArray(orderNos) || orderNos.some(value => typeof value !== 'string' || value.length > 128)) {
    throw new Error('料箱板件数量或订单信息不完整，请重新扫描');
  }
}

export function summarizePendingLoad(boxes: BoxStatistics[]) {
  const orders = new Set<string>();
  let materialQuantity = 0;
  for (const box of boxes) {
    materialQuantity += box.materialQuantity;
    for (const value of box.orderNos) {
      const orderNo = value.trim();
      if (orderNo) orders.add(orderNo);
    }
  }
  return { materialQuantity, orderCount: orders.size };
}
