export interface ToolList { version: number; updatedAt: string; shops: Record<string, { name: string; status: 'active' | 'blocked'; desktops: string[]; phones: 'any' | string[]; mode?: 'live' | 'testing' }> }
export const EMPTY_LIST: ToolList;
export function listText(list: ToolList): string;
export function addShop(list: ToolList, shopId: string, name: string): ToolList;
export function allowDesktop(list: ToolList, shopId: string, machine: string): ToolList;
export function disallowDesktop(list: ToolList, shopId: string, machine: string): ToolList;
export function blockShop(list: ToolList, shopId: string): ToolList;
export function unblockShop(list: ToolList, shopId: string): ToolList;
export function setMode(list: ToolList, shopId: string, mode: string): ToolList;
export function signList(list: ToolList, privatePem: string, now?: Date): { list: ToolList; text: string; sig: string };
export function verifyListText(text: string, sig: string, publicPem: string): boolean;
