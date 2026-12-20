import type { PlatformId } from '../../shared/types'
import { DoubaoDriver } from './doubao'
import type { GenerationDriver } from './types'

/**
 * 驱动注册表。加新平台时在这里注册一次就行，
 * 不用改账号、队列、界面的代码。
 */
const DRIVERS: Partial<Record<PlatformId, GenerationDriver>> = {
  doubao: new DoubaoDriver()
  // 即梦是阶段 C，这里先不注册
}

export function getDriver(platform: PlatformId): GenerationDriver | undefined {
  return DRIVERS[platform]
}
