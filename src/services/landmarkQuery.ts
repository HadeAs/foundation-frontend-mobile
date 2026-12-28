import { request } from './nariRequest';
import type { OperationReceipt } from './locationBinding';

export type LandmarkScope = 'ALL' | 'STANDARD';
export type LandmarkStatus = 'FREE' | 'OCCUPIED';

export interface Landmark {
  locationId: string;
  locationCode: string;
  locationName?: string;
  floorNumber: number;
  status: LandmarkStatus;
  free?: boolean;
  enabled?: boolean;
  containerCode?: string | null;
  bindingVersion?: string | null;
}

export interface LandmarkUnbindRequest {
  requestId: string;
  locationCode: string;
  bindingVersion: string;
}

// 只将明确空闲的地标标绿。保留原始状态供解绑校验，不能根据卡片颜色授权。
export function landmarkDisplayStatus(row: Landmark): LandmarkStatus {
  return row.status === 'FREE' && row.free === true && !row.containerCode && !row.bindingVersion ? 'FREE' : 'OCCUPIED';
}

// 传感器有物也会显示占用。仅允许按列表返回的直接绑定版本释放。
export function canReleaseLandmark(row: Landmark): row is Landmark & { containerCode: string; bindingVersion: string } {
  return row.status === 'OCCUPIED' && row.enabled !== false && row.free !== true && row.locationCode.length <= 128 &&
    typeof row.containerCode === 'string' && !!row.containerCode.trim() &&
    typeof row.bindingVersion === 'string' && /^[0-9a-f]{64}$/.test(row.bindingVersion);
}

interface Page<T> {
  records: T[];
  current: number;
  size: number;
  total: number;
  pages: number;
}
interface Floor { id: string | number; floorNumber: number }
interface Area { areaCode: string; areaName?: string }
export interface LandmarkGroup { code: string; name: string; rows: Landmark[] }

const pageSize = 100;
export const landmarkQueryApi = {
  unbindByLocation: ({ locationCode, bindingVersion, requestId }: LandmarkUnbindRequest) =>
    request<OperationReceipt>('/locations/unbind-by-location', 'POST', { locationCode, bindingVersion, requestId }),
  list: (scope: LandmarkScope, floorNumber: number | undefined, page: number, areaCode?: string) =>
    request<Page<Landmark>>('/locations/status', 'GET', {
      scope, ...(floorNumber !== undefined && { floorNumber }), ...(areaCode && { areaCode }), page: String(page), size: String(pageSize)
    }),
  floors: (floorNumber: number, page: number) => request<Page<Floor>>('/api/v1/business/nari-floor', 'GET', {
    floorNumber, enabled: true, page, size: pageSize, sortBy: 'id', sortOrder: 'ASC'
  }),
  areas: (floorId: Floor['id'], page: number) => request<Page<Area>>('/api/v1/business/nari-area', 'GET', {
    floorId, enabled: true, page, size: pageSize, sortBy: 'id', sortOrder: 'ASC'
  })
};

async function readPages<T>(fetchPage: (page: number) => Promise<Page<T>>, current: () => boolean) {
  const records: T[] = [];
  let total: number | undefined;
  for (let page = 1; current(); page++) {
    const data = await fetchPage(page);
    if (!current()) break;
    if (!data || data.current !== page || data.size !== pageSize || !Number.isSafeInteger(data.total) || data.total < 0 ||
        (total !== undefined && total !== data.total) || data.pages !== Math.ceil(data.total / pageSize) ||
        !Array.isArray(data.records) || data.records.length !== Math.min(pageSize, data.total - records.length)) {
      throw new Error('分页数据不完整或已变化，请刷新重试');
    }
    records.push(...data.records);
    total = data.total;
    if (page >= data.pages) break;
  }
  return records;
}

export async function readLandmarks(scope: LandmarkScope, floor: number, current: () => boolean, areaCode?: string) {
  const rows = await readPages(page => landmarkQueryApi.list(scope, floor, page, areaCode), current);
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row.locationId !== 'string' || !row.locationId.trim() || typeof row.locationCode !== 'string' ||
        !row.locationCode.trim() || row.floorNumber !== floor || ids.has(row.locationId)) {
      throw new Error('地标数据不完整或已变化，请刷新重试');
    }
    ids.add(row.locationId);
  }
  return rows.filter(row => row.enabled !== false);
}

// The floor-wide query owns the card data. Area-filtered queries only identify group membership.
export async function groupLandmarks(rows: Landmark[], scope: LandmarkScope, floor: number, current: () => boolean) {
  const floors = await readPages(page => landmarkQueryApi.floors(floor, page), current);
  const areas = new Map<string, Area>();
  for (const entry of floors) {
    if (!current()) return [];
    if (entry.floorNumber !== floor || !(typeof entry.id === 'number' ? Number.isSafeInteger(entry.id) && entry.id > 0 : /^[1-9]\d*$/.test(entry.id))) {
      throw new Error('楼层资料不完整');
    }
    const list = await readPages(page => landmarkQueryApi.areas(entry.id, page), current);
    for (const area of list) {
      if (area.areaCode?.trim() && area.areaName?.trim()) areas.set(area.areaCode, area);
    }
  }
  const membership = new Map<string, string>();
  for (const areaCode of areas.keys()) {
    if (!current()) return [];
    const members = await readLandmarks(scope, floor, current, areaCode);
    for (const row of members) {
      membership.set(row.locationId, membership.has(row.locationId) ? '' : areaCode);
    }
  }
  const groups = new Map<string, LandmarkGroup>();
  for (const row of rows) {
    const code = membership.get(row.locationId) || '';
    let group = groups.get(code);
    if (!group) {
      group = { code, name: areas.get(code)?.areaName || '', rows: [] };
      groups.set(code, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()];
}
