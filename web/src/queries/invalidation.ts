import type {QueryClient} from '@tanstack/react-query'
import type {Network,Overview} from '../api/networks.ts'
import {keys} from './keys.ts'

export function invalidations(events:ReadonlySet<string>) {
  if (events.has('refresh')) return keys.refresh
  const requested = new Map<string,readonly string[]>()
  const add=(key:readonly string[])=>requested.set(key.join(':'),key)
  for (const event of events) {
    const [kind,id] = event.split(':')
    if (!id) continue
    if (kind==='config' || kind==='node') {
      add(keys.networks)
      add(keys.status)
      add(keys.events(id))
      add(keys.stats(id))
      if (kind==='config') add(keys.historyFor(id))
    } else if (kind==='events') {
      add(keys.networks)
      add(keys.events(id))
    } else if (kind==='stats') add(keys.stats(id))
  }
  return [...requested.values()]
}

export function invalidateUpdates(client:QueryClient,events:ReadonlySet<string>) {
  for (const queryKey of invalidations(events)) {
    void client.invalidateQueries({queryKey},{cancelRefetch:false})
  }
}

export function networkChanged(client:QueryClient,network?:Network) {
  void client.invalidateQueries({queryKey:keys.networks})
  if(network) for (const queryKey of [keys.events(network.id),keys.stats(network.id)]) {
    void client.invalidateQueries({queryKey},{cancelRefetch:false})
  }
}

export function inventoryChanged(client:QueryClient) {
  for (const queryKey of [keys.networks,keys.status]) void client.invalidateQueries({queryKey})
}

export function refreshAfterRestore(client:QueryClient) {
  return client.invalidateQueries({predicate: q=>q.queryKey[0]!=='preview'})
}

export function rememberCreated(client:QueryClient,network:Network) {
  client.setQueryData<Overview>(keys.networks,current=>
    !current || current.networks.some(item=>item.id===network.id)
      ? current : {...current,networks:[...current.networks,network]})
}
