import { IDBFactory as FakeIDBFactory } from "fake-indexeddb";
import { vi } from "vitest";

/**
 * 删除测试数据库，并在连接未响应版本变更时报告泄漏
 */
export function deleteTestDatabase(database: string, factory: IDBFactory = indexedDB): Promise<void> {
    return new Promise((resolve, reject) => {
        const request = factory.deleteDatabase(database);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error(`Test database connection was not released: ${database}`));
    });
}

/**
 * 为使用 idb-keyval 的测试提供独立数据库，结束后关闭该测试打开的连接
 */
export function useTemporaryIndexedDB(): () => Promise<void> {
    const factory = new FakeIDBFactory();
    const connections = new Set<IDBDatabase>();
    const openDatabase = factory.open.bind(factory);
    vi.spyOn(factory, "open").mockImplementation((...args) => {
        const request = openDatabase(...args);
        request.addEventListener("success", () => connections.add(request.result), { once: true });
        return request;
    });
    vi.stubGlobal("indexedDB", factory);
    return async () => {
        connections.forEach((database) => database.close());
        await Promise.all((await factory.databases()).map(({ name }) => deleteTestDatabase(name!, factory)));
    };
}
