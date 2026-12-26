const paths={
  report:'M4 3v16a2 2 0 0 0 2 2h15M9 16v-5m5 5V5m5 11V8',
  home:'M3 10.4 10.65 4a2.1 2.1 0 0 1 2.7 0L21 10.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 21v-6',
  journal:'M7 3h11a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM9 3v18m4-13h3',
  calendar:'M6 5h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V8q0-3 3-3ZM8 3v4m8-4v4M3 10h18M8 14h.2m3.8 0h.2m3.8 0h.2M8 17h.2m3.8 0h.2',
  chat:'M8 4h8q5 0 5 5v4q0 5-5 5h-4l-5.4 3.1.6-3.3Q3 17 3 13V9q0-5 5-5Zm1 7h6',
  hotel:'M3 20V5m0 12h18v3m0-3v-4q0-4-4-4h-5v8M3 14h9m-4-3a1.6 1.6 0 1 0 0-3.2A1.6 1.6 0 1 0 8 11Z',
  pool:'M2 16q2 2 5 0t5 0 5 0 5 0M2 20q2 2 5 0t5 0 5 0 5 0M7 15V6a2 2 0 0 1 4 0m4 9V6a2 2 0 0 1 4 0m-12 3h8m-8 3h8',
  events:'M3 17h18M4.5 17a7.5 7.5 0 0 1 15 0M12 9V6m-1.5 0h3M5 20h14',
  vacancies:'M5 7h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2V9q0-2 2-2Zm4 0V5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5V7M3 12q9 3 18 0m-9 0v3',
  arrive:'M3 12h12m-5-5 5 5-5 5M14 3h5q2 0 2 2v14q0 2-2 2h-5',
  leave:'M11 3H5q-2 0-2 2v14q0 2 2 2h6M9 12h12m-5-5 5 5-5 5',
  menu:'M3 8h18M3 15h11',close:'m6 6 12 12M18 6 6 18',plus:'M5 12h14M12 5v14',
  arrow:'m9 6 6 6-6 6',open:'M6 18 18 6M7 6h11v11',
  refresh:'M20 10a8 8 0 1 0-.4 6M20 4v6h-6',
  check:'m5 12 4.5 4.5L19 7',alert:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 8v5m0 3v.1',
  spark:'M11 5q0 8-8 8 8 0 8 8 0-8 8-8-8 0-8-8ZM19 2v6m-3-3h6',
  orders:'M9 6H6q-2 0-2 2v11q0 2 2 2h12q2 0 2-2V8q0-2-2-2h-3M9 3h6v5H9zM8 12h8m-8 4h5',
};
export function Icon({name,size=20}:{name:keyof typeof paths;size?:number}){
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" fill="none"><path d={paths[name]}/></svg>;
}
