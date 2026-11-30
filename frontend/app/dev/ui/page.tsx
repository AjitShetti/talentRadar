import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { BlurFade } from '@/components/magicui/blur-fade'
import { NumberTicker } from '@/components/magicui/number-ticker'
import { PulseDot } from '@/components/magicui/pulse-dot'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import AnimatedListDemo from './animated-list-demo'
import LayeredDemo from './layered-demo'
import MenuDemo from './menu-demo'
import NavigationDemo from './navigation-demo'
import SegmentedDemo from './segmented-demo'

export const metadata: Metadata = { title: 'UI kit', robots: { index: false, follow: false } }

const VARIANTS = ['default', 'secondary', 'ghost', 'link', 'destructive'] as const
const SIZES = ['sm', 'default', 'lg'] as const
const BADGES = ['neutral', 'accent', 'success', 'warning', 'danger', 'warm'] as const

// The worst cases the kit has to survive at 375px: a 60-character address with no break in it
// and an 80-character role title.
const LONG_EMAIL = 'first.middle.lastname.recruiter@a-long-companies.example.com'
const LONG_ROLE = 'Senior Staff Machine Learning Platform Engineer, Search Relevance & Ranking Team'

const capital = (word: string) => word[0].toUpperCase() + word.slice(1)

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0 space-y-4 border-t border-line-soft pt-8">
      <h2 className="font-display text-xl font-semibold leading-6">{title}</h2>
      {children}
    </section>
  )
}

/** Every component in `components/ui`, in every variant and size. Development only: it is a 404 in production. */
export default function UiGallery() {
  if (process.env.NODE_ENV === 'production') notFound()

  return (
    <main className="page-wrap">
      <header className="day-title">
        <h1 className="day-h1">UI kit</h1>
      </header>

      <div className="space-y-12">
        <Section title="Buttons">
          <div className="space-y-4">
            {VARIANTS.map(variant => (
              <div key={variant} className="flex flex-wrap items-center gap-3">
                {SIZES.map(size => (
                  <Button key={size} variant={variant} size={size}>
                    {capital(variant)} {size}
                  </Button>
                ))}
                <Button variant={variant} disabled>
                  {capital(variant)} disabled
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-3">
              <Button asChild variant="secondary">
                <a href="#long">Anchor as button</a>
              </Button>
            </div>
          </div>
        </Section>

        <Section title="Fields">
          <div className="grid max-w-[560px] gap-5">
            <div className="grid gap-2">
              <Label htmlFor="gallery-name">Name</Label>
              <Input id="gallery-name" placeholder="Asha Rao" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="gallery-email">Email</Label>
              <Input id="gallery-email" type="email" defaultValue={LONG_EMAIL} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="gallery-disabled">Disabled</Label>
              <Input id="gallery-disabled" disabled defaultValue="Not editable" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="gallery-note">Note</Label>
              <Textarea id="gallery-note" placeholder="Anything to remember" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="gallery-stage">Stage</Label>
              <NativeSelect id="gallery-stage" defaultValue="interview">
                <option value="saved">Saved</option>
                <option value="applied">Applied</option>
                <option value="interview">Interview</option>
                <option value="offer">Offer</option>
              </NativeSelect>
            </div>
            <div className="flex min-h-11 items-center gap-3">
              <Checkbox id="gallery-remote" defaultChecked />
              <Label htmlFor="gallery-remote">Remote only</Label>
            </div>
            <div className="flex min-h-11 items-center gap-3">
              <Checkbox id="gallery-hybrid" />
              <Label htmlFor="gallery-hybrid">Hybrid</Label>
            </div>
            <div className="flex min-h-11 items-center gap-3">
              <Checkbox id="gallery-locked" disabled />
              <Label htmlFor="gallery-locked">Disabled</Label>
            </div>
            <div className="flex min-h-11 items-center gap-3">
              <Switch id="gallery-morning" defaultChecked />
              <Label htmlFor="gallery-morning">Morning email</Label>
            </div>
            <div className="flex min-h-11 items-center gap-3">
              <Switch id="gallery-weekly" />
              <Label htmlFor="gallery-weekly">Weekly digest</Label>
            </div>
          </div>
        </Section>

        <Section title="Badges">
          <div className="flex flex-wrap items-center gap-2">
            {BADGES.map(variant => (
              <Badge key={variant} variant={variant}>
                {capital(variant)}
              </Badge>
            ))}
          </div>
        </Section>

        <Section title="Card">
          <div id="long" className="max-w-[560px]">
            <Card>
              <CardHeader>
                <CardTitle>{LONG_ROLE}</CardTitle>
                <CardDescription>{LONG_EMAIL}</CardDescription>
              </CardHeader>
              <CardContent className="text-sm">One object that holds its own controls.</CardContent>
              <CardFooter className="gap-3">
                <Button size="sm">Save</Button>
                <Button size="sm" variant="ghost">Cancel</Button>
              </CardFooter>
            </Card>
          </div>
        </Section>

        <Section title="Table">
          <Table>
            <TableCaption>Three roles on the tracker</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Role</TableHead>
                <TableHead>Company</TableHead>
                <TableHead>Stage</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell>Backend engineer</TableCell>
                <TableCell>Acme</TableCell>
                <TableCell><Badge variant="accent">Applied</Badge></TableCell>
              </TableRow>
              <TableRow>
                <TableCell>Data engineer</TableCell>
                <TableCell>Globex</TableCell>
                <TableCell><Badge variant="warm">Reply due</Badge></TableCell>
              </TableRow>
              <TableRow>
                <TableCell>Platform engineer</TableCell>
                <TableCell>Initech</TableCell>
                <TableCell><Badge variant="success">Offer</Badge></TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </Section>

        <Section title="Skeleton">
          <div className="grid max-w-[560px] gap-3">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-9 w-32 rounded-pill" />
          </div>
        </Section>

        <Section title="Separator">
          <div className="flex h-6 items-center gap-4 text-sm">
            <span>Today</span>
            <Separator orientation="vertical" />
            <span>Tomorrow</span>
          </div>
          <Separator />
        </Section>

        <Section title="Tooltip">
          <TooltipProvider delayDuration={0}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="secondary">Tooltip</Button>
              </TooltipTrigger>
              <TooltipContent>Says what the control does</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </Section>

        <Section title="Scroll area">
          <ScrollArea className="h-32 max-w-[560px] rounded-md border border-border">
            <ul className="list-none space-y-2 p-4 text-sm">
              {Array.from({ length: 12 }, (_, i) => (
                <li key={i}>Row {i + 1}</li>
              ))}
            </ul>
          </ScrollArea>
        </Section>

        <Section title="Sheet">
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="secondary">Open sheet</Button>
            </SheetTrigger>
            <SheetContent>
              <SheetHeader>
                <SheetTitle>Saved search</SheetTitle>
                <SheetDescription>From the right on a desktop, from the bottom on a phone.</SheetDescription>
              </SheetHeader>
              <div className="grid gap-2">
                <Label htmlFor="gallery-sheet-title">Search title</Label>
                <Input id="gallery-sheet-title" placeholder="Backend, Bengaluru" />
              </div>
              <SheetFooter>
                <SheetClose asChild>
                  <Button size="sm" variant="secondary">Cancel</Button>
                </SheetClose>
                <Button size="sm">Save</Button>
              </SheetFooter>
            </SheetContent>
          </Sheet>
        </Section>

        <Section title="Dialog">
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="secondary">Open dialog</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Delete this search?</DialogTitle>
                <DialogDescription>The roles it found stay on your tracker.</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button size="sm" variant="secondary">Keep it</Button>
                </DialogClose>
                <Button size="sm" variant="destructive">Delete</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </Section>

        <Section title="Dropdown menu">
          <MenuDemo />
        </Section>

        <Section title="Menu inside a sheet and a dialog">
          <LayeredDemo />
        </Section>

        <Section title="Navigation menu">
          <NavigationDemo />
        </Section>

        <Section title="Tabs">
          <Tabs defaultValue="roles">
            <TabsList aria-label="Gallery tabs">
              <TabsTrigger value="roles">Roles</TabsTrigger>
              <TabsTrigger value="companies">Companies</TabsTrigger>
              <TabsTrigger value="people">People</TabsTrigger>
            </TabsList>
            <TabsContent value="roles">Eleven roles match this search.</TabsContent>
            <TabsContent value="companies">Four companies are hiring for it.</TabsContent>
            <TabsContent value="people">Two people are worth a message.</TabsContent>
          </Tabs>
        </Section>

        <Section title="Toggle group">
          <div className="flex flex-wrap items-center gap-6">
            <ToggleGroup type="single" variant="outline" defaultValue="week" aria-label="Gallery range">
              <ToggleGroupItem value="day">Day</ToggleGroupItem>
              <ToggleGroupItem value="week">Week</ToggleGroupItem>
              <ToggleGroupItem value="month">Month</ToggleGroupItem>
            </ToggleGroup>
            <ToggleGroup type="multiple" aria-label="Gallery sources">
              <ToggleGroupItem value="greenhouse">Greenhouse</ToggleGroupItem>
              <ToggleGroupItem value="lever">Lever</ToggleGroupItem>
            </ToggleGroup>
          </div>
        </Section>

        <Section title="Accordion">
          <Accordion type="single" collapsible className="max-w-[560px]">
            <AccordionItem value="why">
              <AccordionTrigger>Why is this role shown?</AccordionTrigger>
              <AccordionContent>It matches your title and was posted by the company itself this week.</AccordionContent>
            </AccordionItem>
            <AccordionItem value="how">
              <AccordionTrigger>How fresh is it?</AccordionTrigger>
              <AccordionContent>It was last seen live on the board of the company two days ago.</AccordionContent>
            </AccordionItem>
          </Accordion>
        </Section>

        <Section title="Segmented">
          <SegmentedDemo />
        </Section>

        {/* The four in components/magicui. The ticker, the list and the fade only move once they are in view, so they sit last, below the fold. */}
        <Section title="Number ticker">
          <p className="text-sm text-muted-foreground">Median offer for a backend engineer, in rupees.</p>
          <p id="gallery-ticker" className="font-display text-3xl font-semibold leading-none">
            <NumberTicker value={12128855} />
          </p>
        </Section>

        <Section title="Animated list">
          <AnimatedListDemo />
        </Section>

        <Section title="Pulse dot">
          <div id="gallery-pulse" className="flex flex-wrap items-center gap-6">
            <PulseDot tone="success" label="Live" />
            <PulseDot tone="warm" label="Now" />
            <PulseDot tone="danger" label="Down" />
          </div>
        </Section>

        <Section title="Blur fade">
          <div id="gallery-blur-fade" className="max-w-[560px]">
            <BlurFade delay={0.1}>
              <p className="text-sm leading-6">
                Each block eases in the first time it scrolls into view and stays put after that. With reduced motion it is
                simply there.
              </p>
            </BlurFade>
          </div>
        </Section>
      </div>
    </main>
  )
}
