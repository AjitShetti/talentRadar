import { CAPACITY } from './parts'
import type { DbSize } from './parts'
import type { Plan } from './plan'
import type { LiveScenario } from './types'

/**
 * What each part of a design can do, from the catalogue (spec 6.1) and the scenario: the numbers
 * the engine's step loop divides by. Pure, with no DOM and no random numbers.
 */

/** What one instance of a part takes, by kind of request, and how many it holds at once. */
export interface PartModel {
  baseS: number
  /** Units a second one instance takes of a read and of a write; 0 when it takes none, Infinity when no limit. */
  readRate: number
  writeRate: number
  /** Requests one instance holds at once; 0 for a part with no such limit. */
  inFlight: number
  /** What `instances` is when nothing has changed it. */
  instances: number
  dbSize: DbSize
}

export function modelOf(plan: Plan, scenario: LiveScenario): PartModel[] {
  const outsides = Array.isArray(scenario.outside) ? scenario.outside : []
  const sizeOfDatabase = (p: number): DbSize => {
    const part = plan.parts[p]
    return part.kind === 'database' ? part.knobs.size : 'M'
  }
  return plan.parts.map((part, p): PartModel => {
    const model: PartModel = {
      baseS: 0.001, readRate: 0, writeRate: 0, inFlight: 0, instances: 1, dbSize: 'M',
    }
    const both = (rate: number, latencyMs: number): void => {
      model.readRate = rate
      model.writeRate = rate
      model.baseS = latencyMs / 1000
    }
    switch (part.kind) {
      case 'users':
        break
      case 'outside': {
        const outside = outsides.filter(o => o.id === part.outside)[0]
        if (outside !== undefined) both(outside.capacity, outside.latency_ms)
        else both(1, 1)
        break
      }
      case 'load_balancer':
        both(CAPACITY.load_balancer.per_s, CAPACITY.load_balancer.latency_ms)
        break
      case 'rate_limiter':
        both(CAPACITY.rate_limiter.per_s, CAPACITY.rate_limiter.latency_ms)
        break
      case 'cdn':
        both(Infinity, CAPACITY.cdn.latency_ms)
        break
      case 'service':
        both(CAPACITY.service.per_s, CAPACITY.service.latency_ms)
        model.inFlight = CAPACITY.service.in_flight
        model.instances = part.knobs.instances
        break
      case 'cache':
        both(CAPACITY.cache.per_s, CAPACITY.cache.latency_ms)
        break
      case 'database':
        model.readRate = CAPACITY.database.reads_per_s[part.knobs.size]
        model.writeRate = CAPACITY.database.writes_per_s[part.knobs.size]
        model.baseS = CAPACITY.database.latency_ms / 1000
        model.dbSize = part.knobs.size
        break
      case 'replica': {
        const owner = plan.replicaOf[p]
        model.dbSize = owner >= 0 ? sizeOfDatabase(owner) : 'M'
        model.readRate = CAPACITY.database.reads_per_s[model.dbSize]
        model.baseS = CAPACITY.replica.latency_ms / 1000
        model.instances = part.knobs.count
        break
      }
      case 'queue':
        both(CAPACITY.queue.per_s, CAPACITY.queue.latency_ms)
        break
      case 'worker':
        both(CAPACITY.worker.per_s, CAPACITY.worker.latency_ms)
        model.inFlight = CAPACITY.worker.in_flight
        model.instances = part.knobs.instances
        break
    }
    return model
  })
}
