'use client';

import { todayKyiv } from '@/lib/ops/types';
import css from './chat-starter.module.css';

const paths = {
  bed: 'M2 19v-6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v6M2 17h20M4 11V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4m-8-6v6',
  guests: 'M2 20v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v1M8.5 4a3.5 3.5 0 1 1 0 7 3.5 3.5 0 1 1 0-7ZM16 4a3.5 3.5 0 0 1 0 7m1 3a5 5 0 0 1 5 5v1',
  movements: 'M3 7h17l-4-4m5 14H4l4 4',
  month: 'M6 5h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V8q0-3 3-3ZM8 3v4m8-4v4M3 10h18M8 14h2m4 0h2m-8 3h2',
  order: 'M5 6h14M5 12h14M5 18h9',
  payment: 'M5 5h14q3 0 3 3v8q0 3-3 3H5q-3 0-3-3V8q0-3 3-3ZM2 10h20M6 15h4',
};

type Props = {
  day?: string;
  journal?: boolean;
  disabled?: boolean;
  onAsk: (prompt: string, day: string) => void;
};

const shortDate = (day: string) => day.split('-').reverse().join('.');

const hotelCommands = [
  {icon: paths.bed, title: 'Знайти номер', prompt: (day: string) => 'Які номери вільні на одну ніч з ' + shortDate(day) + '?'},
  {icon: paths.guests, title: 'Хто проживає?', prompt: (day: string) => 'Покажи всі бронювання на ' + day + '.'},
  {icon: paths.movements, title: 'Заїзди й виїзди', prompt: (day: string) => 'Покажи заїзди й виїзди на ' + shortDate(day) + '.'},
];

const journalCommands = [
  {icon: paths.month, title: 'Підсумки місяця', prompt: () => 'Покажи підсумки журналу за цей місяць.'},
  {icon: paths.order, title: 'Замовлення', prompt: () => 'Скільки замовлень цього місяця?'},
  {icon: paths.payment, title: 'Завдатки', prompt: () => 'Скільки записів про завдатки цього місяця?'},
];

export function ChatStarterDeck({day, journal, disabled, onAsk}: Props) {
  const commands = journal ? journalCommands : hotelCommands;
  return <div className={css.welcome}>
    <div className={css.commands} role="group" aria-label="Швидкі команди">
      {commands.map(command => <button type="button" key={command.title} disabled={disabled}
        onClick={() => {
          // The board passes its visible day. The standalone chat starts on today's Kyiv date.
          const target = day ?? todayKyiv();
          onAsk(command.prompt(target), target);
        }}>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none"
          stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d={command.icon}/>
        </svg>
        <span>{command.title}</span>
      </button>)}
    </div>
  </div>;
}
