import type {ReactNode} from 'react'
import {Tabs,TabsList,TabsTrigger,TabsContent} from '@/components/ui'
import {settingsSections,type SettingsSection} from '@/lib/navigation'

export function ConfigTabs({section,change,invalid,children}:{
  section:SettingsSection
  change:(section:SettingsSection)=>void
  invalid?:SettingsSection
  children:ReactNode
}) {
  return <Tabs className="config-tabs" value={section} onValueChange={key=>{
    const tab=settingsSections.find(item=>item.section===key)
    if (tab) change(tab.section)
  }}>
    <TabsList variant="line" aria-label="配置分类">
      {settingsSections.map(item=><TabsTrigger key={item.section} value={item.section}
        aria-label={item.title} data-invalid={invalid===item.section || undefined}>
        {item.title}
      </TabsTrigger>)}
    </TabsList>
    <TabsContent value={section} key={section} className="network-editor">{children}</TabsContent>
  </Tabs>
}
