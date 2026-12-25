import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const prototype = readFileSync(resolve('docs/workbench-prototype.html'), 'utf8');

describe('离线物流原型工作台', () => {
  let frame: HTMLIFrameElement;
  let doc: Document;

  beforeEach(() => {
    frame = document.createElement('iframe');
    document.body.appendChild(frame);
    doc = frame.contentDocument!;
    doc.open();
    doc.write(prototype);
    doc.close();
  });

  afterEach(() => frame.remove());

  function element<T extends HTMLElement>(selector: string): T {
    const match = doc.querySelector<T>(selector);
    if (!match) throw new Error('原型中缺少 ' + selector);
    return match;
  }

  function open(route: string) {
    const select = element<HTMLSelectElement>('[data-screen-picker]');
    if (route === 'line-side-inbound-records') {
      expect(select.querySelector('[value="line-side-inbound-records"]')).toBeNull();
      const win = frame.contentWindow!;
      win.location.hash = route;
      win.dispatchEvent(new Event('hashchange'));
      return;
    }
    select.value = route;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function scan(code: string) {
    const input = element<HTMLInputElement>('[data-sequence-input]');
    input.value = code;
    element('[data-action="scan-input"]').click();
  }

  it('快速发起物流任务拒绝先扫料车，已绑定料车也不能代替库位', async () => {
    open('logistics-create');
    expect(element<HTMLInputElement>('[data-sequence-input]').placeholder).toBe('请扫描起始库位');
    scan('CAR-NR-0098');
    await vi.waitFor(() => expect(element('.nari-toast').textContent).toContain('请先扫描起始库位'));
    expect(element('.quick-source').textContent).not.toContain('CAR-NR-0098');
    expect(doc.querySelector('.quick-target')).toBeNull();
    scan('KW-BOUND-CAR');
    await vi.waitFor(() => expect(element('.quick-source').textContent).toContain('CAR-NR-0098'));
    expect(element('.quick-source .nari-tag').parentElement?.textContent).toContain('料车');
    scan('KW-03-02');
    await vi.waitFor(() => expect(element('.nari-toast').textContent).toContain('请扫描料车'));
    expect(element('.quick-source').textContent).toContain('KW-BOUND-CAR');
    expect(doc.querySelector('[role="dialog"]')).toBeNull();
  });

  it('快速发起物流任务从成品发货跳转后等待扫码，仅按库位取目标', async () => {
    const requests: { action: string; payload: unknown }[] = [];
    doc.addEventListener('nari-mock-request', event => requests.push((event as CustomEvent).detail), true);
    open('finished-shipping');
    scan('CAR-NR-0098');
    await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-action="new-business-submit"]').disabled).toBe(false));
    element('[data-action="new-business-submit"]').click();
    const accept = await vi.waitFor(() => element('[data-modal-primary="shipping-logistics"]'));
    accept.click();
    expect(element('.quick-source').textContent).toContain('发货料车CAR-NR-0098');
    expect(requests.some(r => r.action === 'logistics-options')).toBe(false);
    scan('KW-BOUND-CAR');
    await vi.waitFor(() => expect(element('.quick-target')).toBeTruthy());
    element('.quick-target').click();
    await vi.waitFor(() => expect(requests.find(r => r.action === 'logistics-create')?.payload).toMatchObject({
      shippingNo: 'FH-20260907-001', originLocationCode: 'KW-BOUND-CAR'
    }));
  });

  it.each([
    ['KW-BOUND-CAR', true],
    ['KW-03-02', false],
  ] as const)('快速发起物流任务首扫 %s，补扫或更换料车，点目标前不写车位', async (site, rescan) => {
    const car = 'CAR-0101';
    const requests: { action: string; payload: unknown }[] = [];
    doc.addEventListener('nari-mock-request', event => requests.push((event as CustomEvent).detail), true);
    open('logistics-create');
    scan(site);
    await vi.waitFor(() => expect(element('.quick-source').textContent).toContain(site));
    scan(car);
    if (rescan) {
      await vi.waitFor(() => expect(element('[role="dialog"]').textContent).toContain('仅更新本页信息'));
      element('[data-modal-primary="quick-rebind"]').click();
    }
    await vi.waitFor(() => expect(element('.quick-source').textContent).toContain(car));
    expect(requests.filter(r => r.action === 'logistics-options').map(r => r.payload)).toEqual([{ scanCode: site }]);
    expect(requests.some(r => ['location-bind', 'location-unbind', 'logistics-create'].includes(r.action))).toBe(false);
    element('.quick-target').click();
    await vi.waitFor(() => expect(element('[data-stage]').textContent).toContain('运输任务已创建'));
    expect(requests.filter(r => r.action === 'logistics-create').map(r => r.payload)).toEqual([
      expect.objectContaining({ object: { containerType: 'VEHICLE', containerCode: car }, originLocationCode: site })
    ]);
    expect(element('.quick-source').textContent).not.toContain(car);
    expect(doc.querySelector('.quick-target')).toBeNull();
  });

  it.each([
    ['CAR-APPLY-77', '是'],
    ['CAR-NR-0098', '否'],
    ['BOX-NR-240821', '单箱成功'],
    ['CAR-LOCKED', '申请失败'],
  ])('缴库申请后续缴库发起交互（%s，%s）', async (code, choice) => {
    const requests: { action: string; payload: { code?: string; containerCode?: string } }[] = [];
    doc.addEventListener('nari-mock-request', event => requests.push((event as CustomEvent).detail), true);
    open('warehouse-apply');
    scan(code);
    const submit = () => element<HTMLButtonElement>('[data-action="new-business-submit"]');
    await vi.waitFor(() => expect(submit().disabled).toBe(false));
    submit().click();
    if (choice === '单箱成功' || choice === '申请失败') {
      await vi.waitFor(() => expect(element('.nari-toast').textContent).toContain(choice === '单箱成功' ? '缴库申请成功' : '不允许此操作'));
      expect(doc.querySelector('[role="dialog"]')).toBeNull();
    } else {
      await vi.waitFor(() => expect(element('[role="dialog"]').getAttribute('aria-label')).toBe('是否发起缴库'));
      const dialog = element('[role="dialog"]');
      expect(dialog.textContent).toContain(code);
      expect(dialog.textContent).toContain('JK-DEMO-');
      if (choice === '否') element('[data-modal-close]').click();
      else {
        element('[data-modal-primary]').click();
        await vi.waitFor(() => expect(submit().disabled).toBe(false));
        expect(element('.nari-appbar-title').textContent).toBe('缴库发起');
        const screen = element('[data-device]').textContent;
        for (const value of [code, 'KW-03-02', '一号入库接驳台', '8 件']) expect(screen).toContain(value);
        expect(requests.filter(r => r.action === 'warehouse-send-query').map(r => r.payload.code)).toEqual([code]);
        expect(requests.some(r => r.action === 'warehouse-send-submit')).toBe(false);
        submit().click();
        await vi.waitFor(() => expect(element('.nari-toast').textContent).toContain('物流任务创建成功'));
        expect(requests.filter(r => r.action === 'warehouse-send-submit').map(r => r.payload.containerCode)).toEqual([code]);
      }
    }
    if (choice !== '是') {
      expect(element('.nari-appbar-title').textContent).toBe('缴库申请');
      expect(requests.some(r => r.action.startsWith('warehouse-send'))).toBe(false);
      expect(submit().disabled).toBe(choice !== '申请失败');
    }
    expect(requests.filter(r => r.action === 'warehouse-apply-submit')).toHaveLength(1);
  });

  it.each([
    ['BOX-NR-240821', 'KW-BOUND-BOX', '一号料箱暂存位', 'BOX'],
    ['CAR-NR-0098', 'KW-BOUND-CAR', '二号料车暂存位', 'VEHICLE'],
  ])('位置绑定保留目标库位和 %s，解绑原库位后可单独确认新绑定', async (code, original, name, type) => {
    open('location-bind');
    const stage = element('[data-stage]');
    const bind = () => element<HTMLButtonElement>('[data-action="location-success"]');
    const writes: { action: string; payload: unknown }[] = [];
    doc.addEventListener('nari-mock-request', event => {
      const request = (event as CustomEvent).detail;
      if (['location-unbind', 'location-bind'].includes(request.action)) writes.push(request);
    }, true);
    scan('KW-03-02');
    await vi.waitFor(() => expect(stage.textContent).toContain('三号缓存位'));
    scan(code);
    await vi.waitFor(() => expect(stage.textContent).toContain(name));
    expect(stage.textContent).toContain(original);
    expect(bind().disabled).toBe(true);

    element('[data-action="unbind-original"]').click();
    expect(element('[role="dialog"]').textContent).toContain(original + ' · ' + name);
    expect(element('[role="dialog"]').textContent).toContain(code);
    element('[data-modal-close]').click();
    expect(writes).toHaveLength(0);
    expect(bind().disabled).toBe(true);

    element('[data-wb="fail-original-unbind"]').click();
    element('[data-action="unbind-original"]').click();
    element('[data-modal-primary="unbind-original"]').click();
    await vi.waitFor(() => expect(stage.querySelector('[role="alert"]')?.textContent).toContain('原库位占用状态尚未同步'));
    expect(bind().disabled).toBe(true);
    for (const value of [original, name, 'KW-03-02', code]) expect(stage.textContent).toContain(value);
    element('[data-action="unbind-original"]').click();
    element('[data-modal-primary="unbind-original"]').click();
    await vi.waitFor(() => expect(bind().disabled).toBe(false));
    expect(stage.querySelector('[data-action="unbind-original"]')).toBeNull();
    expect(stage.textContent).not.toContain(original);
    for (const value of ['待绑定', 'KW-03-02', code]) expect(stage.textContent).toContain(value);
    expect(writes).toHaveLength(2);
    for (const request of writes) expect(request).toMatchObject({
      action: 'location-unbind', payload: { locationCode: original, container: { containerCode: code, containerType: type } },
    });
    bind().click();
    await vi.waitFor(() => expect(stage.textContent).toContain('位置绑定成功'));
    expect(writes[2]).toMatchObject({ action: 'location-bind', payload: { locationCode: 'KW-03-02', containerCode: code } });
    scan(original);
    await vi.waitFor(() => expect(stage.textContent).toContain('当前库位无绑定容器'));
  });

  it('位置绑定可直接绑定无原库位的容器，已占用的目标仍使用解绑容器按钮', async () => {
    open('location-bind');
    const stage = element('[data-stage]');
    scan('KW-03-02');
    await vi.waitFor(() => expect(stage.textContent).toContain('当前库位无绑定容器'));
    scan('BOX-FREE-01');
    await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-action="location-success"]').disabled).toBe(false));
    expect(stage.querySelector('[data-action="unbind-original"]')).toBeNull();
    element('[data-action="clear-page"]').click();
    scan('KW-BOUND-CAR');
    await vi.waitFor(() => expect(stage.querySelector('[data-action="location-unbind"]')).toBeTruthy());
    expect(stage.querySelector('[data-action="unbind-original"]')).toBeNull();
    element('[data-action="location-unbind"]').click();
    element('[data-modal-primary="location-unbind"]').click();
    await vi.waitFor(() => expect(stage.textContent).toContain('容器解绑成功'));
    expect(stage.textContent).toContain('请先扫描库位');
  });

  it('三类菜单均可进入，并展示对应的操作说明', () => {
    const entries = Array.from(doc.querySelectorAll<HTMLElement>('.nari-menu-entry'), menu => ({
      name: menu.textContent?.trim(),
      route: menu.dataset.go!,
    }));
    expect(entries).toHaveLength(20);
    expect(new Set(entries.map(menu => menu.route)).size).toBe(20);
    for (const menu of entries) {
      open(menu.route);
      expect(element('.nari-appbar-title').textContent).toBe(menu.name);
      expect(element('[data-guide] li').textContent).toBeTruthy();
    }
    expect(doc.querySelector('iframe, script[src], link[rel="stylesheet"]')).toBeNull();
  });

  it.each([
    ['AGV-20260904-0015', 0, '调度正在处理中'],
    ['AGV-20260904-0018', 1, '当前运输单未挂起'],
    ['AGV-20260904-0017', 1, '任务已继续'],
  ] as const)('运输单 %s 按当前资格显示操作或原因', async (id, index, result) => {
    open('logistics-cancel');
    const actions = element(`[data-cancel-task="${id}"] .transport-actions`);
    const buttons = actions.querySelectorAll('button');
    expect(Array.from(buttons, b => b.textContent)).toEqual(['取消任务', '继续任务']);
    expect(buttons[0].className).toBe(buttons[1].className);
    const allowed = id === 'AGV-20260904-0017';
    expect(buttons[index].disabled).toBe(!allowed);
    const request = vi.fn();
    doc.addEventListener('nari-mock-request', request, true);
    buttons[index].click();
    expect(request).not.toHaveBeenCalled();
    if (!allowed) {
      expect(actions.textContent).toContain(result); expect(doc.querySelector('[data-modal-primary]')).toBeNull();
      return;
    }
    element('[data-modal-primary]').click();
    await vi.waitFor(() => expect(doc.querySelector('.nari-toast')?.textContent).toContain(result));
    expect(request).toHaveBeenCalledOnce();
    expect(element(`[data-cancel-task="${id}"] [data-wb="resume-transport"]`).hasAttribute('disabled')).toBe(true);
  });

  it('地标查询默认一楼，每层直接显示全部地标，筛选和刷新保留当前条件', () => {
    open('landmark-query');
    const tiles = () => Array.from(doc.querySelectorAll('.landmark-tile'));
    const headings = () => Array.from(doc.querySelectorAll('.landmark-group h3'), h => h.textContent);
    expect(Array.from(doc.querySelectorAll('[data-wb="landmark-floor"]'), b => b.textContent)).toEqual(['一楼', '二楼', '三楼', '四楼']);
    expect(element('[data-wb="landmark-floor"][aria-pressed="true"]').textContent).toBe('一楼');
    expect(Array.from(doc.querySelectorAll('.landmark-legend span'), s => s.textContent)).toEqual(['空闲', '占用', '预占', '未知']);
    for (const floor of [1, 2, 3, 4]) {
      element(`[data-wb="landmark-floor"][data-value="${floor}"]`).click();
      const codes = tiles().map(tile => tile.querySelector('small')?.textContent);
      expect(codes).toHaveLength(24); expect(new Set(codes).size).toBe(24);
      expect(codes.every(code => code?.startsWith(floor + 'F'))).toBe(true);
      expect(codes[23]).toBe(floor + 'F03-01-010');
      expect(element('.landmark-tools output').textContent).toBe('共 24 个');
      expect(doc.querySelector('.landmark-footer button')).toBeNull();
    }
    element('[data-wb="landmark-floor"][data-value="3"]').click();
    expect(headings()).toEqual(['三楼 / 板件调试区', '三楼 / 库房接收区', '三楼 / 线边暂存区']);
    const scope = element<HTMLSelectElement>('[data-landmark="scope"]');
    scope.value = 'STANDARD'; scope.dispatchEvent(new Event('change', { bubbles: true }));
    element('[data-wb="landmark-floor"][data-value="4"]').click();
    element('[data-wb="refresh-landmarks"]').click();
    expect(tiles()).toHaveLength(12); expect(headings()).toEqual(['四楼']);
    expect(element('.landmark-tools output').textContent).toBe('共 12 个');
    expect(element<HTMLSelectElement>('[data-landmark="scope"]').value).toBe('STANDARD');
  });

  it('混扫去重后只将最终确认的箱写入历史，冲突保留整批', () => {
    open('line-side-inbound');
    scan('BOX-4F-EAST');
    scan('BOX-4F-01');
    scan('CAR-4F-01');
    scan('CAR-4F-EMPTY');
    expect(doc.querySelectorAll('[data-wb="remove-box"]')).toHaveLength(3);
    element('[data-wb="remove-box"][data-value="BOX-4F-01"]').click();
    element('[data-wb="scenario"][data-value="conflict"]').click();
    element('[data-wb="inbound-submit"]').click();
    expect(element<HTMLButtonElement>('[data-wb="inbound-submit"]').disabled).toBe(true);
    open('line-side-inbound-records');
    scan('BOX-4F-EAST');
    expect(doc.querySelector('[data-wb="record-detail"]')).toBeNull();
    open('line-side-inbound');
    element('[data-wb="recheck"]').click();
    element('[data-wb="inbound-submit"]').click();
    open('line-side-inbound-records');
    scan('BOX-4F-EAST');
    element('[data-wb="record-detail"]').click();
    expect(element('[role="dialog"]').textContent).toContain('00031');
    element('[data-modal-close]').click();
    scan('BOX-4F-01');
    expect(doc.querySelector('[data-wb="record-detail"]')).toBeNull();
  });

  function setRejectionReason(value: string) {
    const reason = element<HTMLTextAreaElement>('[data-reject-reason]');
    reason.value = value;
    reason.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('跨申请不予上架统一使用一个原因，仅处理已选箱，余箱仍可接收', () => {
    const choose = '[data-wb="choose-reject-boxes"][data-value="JK-DEMO-01"]';
    const apply = '[data-modal-primary="apply-reject-boxes"]';
    const footer = () => element<HTMLButtonElement>('[data-wb="reject"]');
    open('receive-box');
    scan('BOX-AP-01');
    element('[data-wb="receive-application"]').click();
    expect(element('[role="dialog"]').textContent).toContain('是否解绑车与位置关系');
    element('[data-modal-primary="confirm-release"]').click();
    expect(element('[role="dialog"]').textContent).toContain('等待料箱处理');
    element('[data-modal-close]').click();
    open('pending-tasks');
    element('[data-wb="app-details"][data-value="JK-DEMO-01"]').click();
    expect(element('[role="dialog"]').textContent).toContain('SO-20260901-018 · 5 件');
    element('[data-modal-close]').click();
    const filter = element<HTMLInputElement>('[data-task-filter="carrier"]');
    filter.value = '尚未查询的编号';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(footer().disabled).toBe(true);
    expect(doc.querySelector('[data-reject-single="JK-DEMO-01"]')).toBeNull();
    expect(element(choose).closest('.wb-card')?.firstElementChild).toBe(element(choose));
    const state = () => element(choose).getAttribute('aria-checked');
    expect(element(choose).getAttribute('role')).toBe('checkbox');
    expect(state()).toBe('false');
    element(choose).click();
    expect(Array.from(doc.querySelectorAll<HTMLInputElement>('[data-reject-box]'), el => el.value))
      .toEqual(['BOX-AP-02', 'BOX-AP-03', 'BOX-AP-04']);
    element('[data-reject-box][value="BOX-AP-02"]').click();
    element('[data-reject-box][value="BOX-AP-03"]').click();
    expect(element(apply).textContent).toContain('2 箱');
    element(apply).click();
    expect(state()).toBe('mixed');
    expect(footer().textContent).toContain('2 箱');
    element('[data-reject-single="JK-DEMO-02"]').click();
    expect(element<HTMLInputElement>('[data-reject-single="JK-DEMO-02"]').checked).toBe(true);
    element('[data-wb="next-apps"]').click();
    element('[data-reject-single="JK-DEMO-11"]').click();
    expect(footer().textContent).toContain('4 箱');
    element(choose).click();
    expect(element<HTMLInputElement>('[data-reject-box][value="BOX-AP-02"]').checked).toBe(true);
    element('[data-reject-box][value="BOX-AP-04"]').click();
    element('[data-modal-close]').click();
    expect(state()).toBe('mixed');
    footer().click();
    const dialog = element('[role="dialog"]');
    expect(Array.from(dialog.querySelectorAll('.wb-card'), row => [row.querySelector('strong')?.textContent, row.querySelector('small')?.textContent]))
      .toEqual([['JK-DEMO-01', 'BOX-AP-02、BOX-AP-03'], ['JK-DEMO-02', 'BOX-SINGLE-02'], ['JK-DEMO-11', 'BOX-SINGLE-11']]);
    expect(dialog.querySelectorAll('textarea')).toHaveLength(1);
    expect(dialog.textContent).not.toContain('BOX-AP-04');
    setRejectionReason('外箱破损');
    const confirm = element<HTMLButtonElement>('[data-modal-primary="reject-confirm"]');
    expect(confirm.textContent).toBe('确认提交（4 箱）');
    confirm.click();
    expect(element('.nari-toast').textContent).toContain('4 箱');
    expect(doc.querySelector('[data-reject-single="JK-DEMO-02"]')).toBeNull();
    expect(element<HTMLInputElement>('[data-reject-single="JK-DEMO-03"]').checked).toBe(false);
    expect(element(choose).closest('.wb-card')?.textContent)
      .toContain('待接收 1 箱 · 实收 1 / 4 箱 · 不予上架 2 箱');
    expect(state()).toBe('false');
    element(choose).click();
    expect(Array.from(doc.querySelectorAll<HTMLInputElement>('[data-reject-box]'), el => el.value)).toEqual(['BOX-AP-04']);
    element('[data-reject-box][value="BOX-AP-04"]').click();
    element(apply).click();
    expect(state()).toBe('true');
    element(choose).click();
    expect(element<HTMLInputElement>('[data-reject-box][value="BOX-AP-04"]').checked).toBe(true);
    element('[data-reject-box][value="BOX-AP-04"]').click();
    element(apply).click();
    expect(state()).toBe('false');
    open('receive-box');
    for (const code of ['BOX-AP-02', 'BOX-AP-03', 'BOX-SINGLE-02', 'BOX-SINGLE-11']) {
      scan(code);
      expect(element('.nari-toast').textContent).toContain('外箱破损');
    }
    scan('CAR-AP-01');
    expect(Array.from(doc.querySelectorAll<HTMLElement>('[data-wb="receipt-lines"]'), el => el.dataset.value))
      .toEqual(['BOX-AP-04']);
    element('[data-wb="receive-application"]').click();
    element('[data-modal-close]').click();
    open('pending-tasks');
    expect(doc.querySelector(choose)).toBeNull();
  });

  it('不予上架须选箱并填写原因，取消不生效，最后一个待接收箱提交后该单退出清单', () => {
    open('pending-tasks');
    const box = '[data-reject-single="JK-DEMO-02"]';
    const footer = () => element<HTMLButtonElement>('[data-wb="reject"]');
    const submit = () => element<HTMLButtonElement>('[data-modal-primary="reject-confirm"]');
    expect(doc.querySelector('[data-wb="choose-reject-boxes"][data-value="JK-DEMO-02"]')).toBeNull();
    expect(footer().disabled).toBe(true);
    element(box).click();
    expect(doc.querySelector('[role="dialog"]')).toBeNull();
    element('[data-wb="choose-reject-boxes"]').click();
    element('[data-reject-box][value="BOX-AP-04"]').click();
    element('[data-modal-primary="apply-reject-boxes"]').click();
    expect(footer().textContent).toContain('2 箱');
    element('[data-wb="choose-reject-boxes"]').click();
    element('[data-reject-box][value="BOX-AP-04"]').click();
    element('[data-modal-primary="apply-reject-boxes"]').click();
    expect(footer().textContent).toContain('1 箱');
    expect(element<HTMLInputElement>(box).checked).toBe(true);
    element(box).click();
    expect(footer().disabled).toBe(true);
    element(box).click();
    footer().click();
    expect(element('[role="dialog"]').textContent).toContain('BOX-SINGLE-02');
    expect(submit().disabled).toBe(true);
    setRejectionReason('   ');
    expect(submit().disabled).toBe(true);
    setRejectionReason('标签破损');
    expect(submit().disabled).toBe(false);
    element('[data-modal-close]').click();
    expect(element<HTMLInputElement>(box).checked).toBe(true);
    footer().click();
    expect(element<HTMLTextAreaElement>('[data-reject-reason]').value).toBe('');
    setRejectionReason('数量不符');
    submit().click();
    expect(doc.querySelector(box)).toBeNull();
    expect(footer().disabled).toBe(true);
    expect(element('[data-wb="choose-reject-boxes"]').closest('.wb-card')?.textContent).toContain('待接收 4 箱');
  });
});
