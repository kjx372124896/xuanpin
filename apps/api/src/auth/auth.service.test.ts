import assert from "node:assert/strict";
import test from "node:test";
import * as bcrypt from "bcryptjs";
import { AuthService } from "./auth.service";
import { hashDeviceToken } from "./device-binding.service";
import { parseDeviceInfo } from "./device-info";

const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36";

for (const role of ["EMPLOYEE", "ADMIN"] as const) {
  test(`${role} 登录成功时会绑定当前浏览器并把设备哈希写入登录会话`, async () => {
    const passwordHash = await bcrypt.hash("password123", 4);
    const user = {
      id: "user-1", username: "tester", passwordHash, name: "测试用户", employeeNo: null,
      department: null, role, employmentStatus: "ACTIVE", accountStatus: "ACTIVE", canImport: true,
    };
    let createdSession: Record<string, unknown> | undefined;
    const prisma = {
      user: { findUnique: async () => user },
      loginSession: { create: async ({ data }: { data: Record<string, unknown> }) => { createdSession = data; return {}; } },
    };
    const deviceBindingService = { authorizeLogin: async () => ({ allowed: true as const }) };
    const result = await new AuthService(prisma as never, deviceBindingService as never)
      .login("tester", "password123", undefined, parseDeviceInfo(userAgent), "203.0.113.9");

    assert.equal(result.status, "AUTHENTICATED");
    assert.ok("deviceToken" in result);
    assert.equal(createdSession?.deviceTokenHash, hashDeviceToken(result.deviceToken));
    assert.equal(createdSession?.userId, user.id);
  });
}

for (const role of ["EMPLOYEE", "ADMIN"] as const) {
  test(`${role} 新浏览器需要管理员审批，不创建登录会话`, async () => {
    const passwordHash = await bcrypt.hash("password123", 4);
    const user = {
      id: "employee-1", username: "employee", passwordHash, name: "员工", employeeNo: null,
      department: null, role, employmentStatus: "ACTIVE", accountStatus: "ACTIVE", canImport: false,
    };
    let sessionCreates = 0;
    const prisma = {
      user: { findUnique: async () => user },
      loginSession: { create: async () => { sessionCreates += 1; return {}; } },
    };
    const deviceBindingService = { authorizeLogin: async () => ({ allowed: false as const, requestId: "request-1" }) };
    const result = await new AuthService(prisma as never, deviceBindingService as never)
      .login("employee", "password123", undefined, parseDeviceInfo(userAgent), "203.0.113.9");

    assert.equal(result.status, "PENDING_APPROVAL");
    if (result.status === "PENDING_APPROVAL") assert.equal(result.requestId, "request-1");
    assert.equal(sessionCreates, 0);
  });
}

test("超级管理员在不同浏览器直接登录，不调用设备绑定审批且不撤销其他会话", async () => {
  const user = {
    id: "super-1", username: "admin", passwordHash: await bcrypt.hash("password123", 4), name: "超级管理员",
    employeeNo: null, department: null, role: "SUPER_ADMIN", employmentStatus: "ACTIVE", accountStatus: "ACTIVE", canImport: true,
  };
  const sessions: Record<string, unknown>[] = [];
  const prisma = {
    user: { findUnique: async () => user },
    loginSession: { create: async ({ data }: { data: Record<string, unknown> }) => { sessions.push(data); return {}; } },
  };
  const binding = { authorizeLogin: async () => { assert.fail("超级管理员不应进入设备审批"); } };
  const service = new AuthService(prisma as never, binding as never);
  for (const deviceToken of [undefined, "a".repeat(64), "b".repeat(64)]) {
    const result = await service.login("admin", "password123", deviceToken, parseDeviceInfo(userAgent), "203.0.113.9");
    assert.equal(result.status, "AUTHENTICATED");
    assert.equal(sessions.at(-1)?.deviceTokenHash, null);
    assert.equal(sessions.at(-1)?.userId, user.id);
  }
  assert.equal(sessions.length, 3);
  assert.equal(new Set(sessions.map((session) => session.tokenHash)).size, 3);

  await assert.rejects(service.login("admin", "wrong-password", undefined, parseDeviceInfo(userAgent), "203.0.113.9"), /账号或密码不正确/);
  for (const state of [{ accountStatus: "DISABLED", employmentStatus: "ACTIVE" }, { accountStatus: "ACTIVE", employmentStatus: "LEFT" }]) {
    Object.assign(user, state);
    await assert.rejects(service.login("admin", "password123", undefined, parseDeviceInfo(userAgent), "203.0.113.9"), /账号已停用或员工状态不是在职/);
  }
  assert.equal(sessions.length, 3);
});
