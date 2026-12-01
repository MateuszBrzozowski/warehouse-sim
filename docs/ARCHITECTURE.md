# Architektura techniczna

Symulacja to czysty TypeScript, niezależny od Reacta, uruchamiany w Web Workerze. React wyświetla tylko panele, a plan hali rysuje się w PixiJS. Dzięki temu tysiące lokacji i ruchomych wózków nie blokują interfejsu.

Powiązane: [DESIGN.md](./DESIGN.md) · model danych: [`src/sim/model/types.ts`](../src/sim/model/types.ts)

```
┌─────────────────┐    ┌──────────────────┐    ┌───────────────────┐
│ Interfejs React │ ◄─ │ Stan UI (Zustand)│ ─► │ Plan hali (PixiJS)│
│ panele, raporty │    │ ostatnia migawka │    │ lokacje, wózki    │
└────────┬────────┘    └────────▲─────────┘    └───────────────────┘
         │ komendy gracza       │ migawki co 100–200 ms
         ▼                      │
┌────────────────────────────────────────┐    ┌───────────────────┐
│ Silnik symulacji (Web Worker)          │ ─► │ Zapis (IndexedDB) │
│ stały krok, seed, podsystemy           │    │ autozapis, JSON   │
└────────────────────────────────────────┘    └───────────────────┘
```

Gracz nigdy nie zmienia stanu bezpośrednio: wysyła komendę do silnika, a zmianę zobaczy w następnej migawce.

## Stack

| Warstwa | Wybór | Dlaczego |
| --- | --- | --- |
| Budowanie | Vite + TypeScript | Szybki start, typy pilnują reguł symulacji |
| Interfejs | React | Panele, tabele, raporty, ustawienia WMS |
| Stan interfejsu | Zustand | Prosty magazyn stanu na ostatnią migawkę z symulacji |
| Plan hali | PixiJS (WebGL) | Szybkie rysowanie tysięcy lokacji i ruchu wózków, zoom i przesuwanie |
| Silnik symulacji | Własny, w Web Workerze | Stały krok czasu, determinizm, nie blokuje UI |
| Zapis gry | IndexedDB (np. biblioteka Dexie) + eksport JSON | Bez kont i backendu, autozapis |
| Testy | Vitest | Testy silnika bez przeglądarki |

## Zasady silnika

- **Stały krok:** np. 1 s czasu gry na krok. Przyspieszenie x1–x60 oznacza więcej kroków na sekundę rzeczywistą, a nie dłuższy krok.
- **Determinizm:** losowość tylko z generatora z ziarnem (seed). Ta sama gra z tym samym ziarnem daje ten sam wynik, co bardzo ułatwia debugowanie.
- **Podsystemy w ustalonej kolejności w każdym kroku:** zdarzenia zewnętrzne (TIR-y, zamówienia) → WMS tworzy zadania → przydział zadań → ruch ludzi i wózków → wykonanie czynności → ekonomia i KPI.
- **Ruch – graf pasów** (`pathing/graph.ts`): pasy jazdy generuje `worldgen/warehouse.ts`. Każda droga to linia (oś); współliniowe pasy stykające się końcami (np. aleje A-03 i B-03) łączą się w jedną linię. Linia dwukierunkowa ma dwa tory jednokierunkowe (prawy pas w każdą stronę, `LANE_OFFSET_M` = 0,8 m od osi), aleja robocza – jeden tor na osi. Wózek naprawdę jedzie po torze (rysunek nie dokłada przesunięcia). Koniec linii leżący na osi innej drogi jest przedłużony do jej dalszego toru, więc tory się przecinają; punkt przecięcia to węzeł wspólny dla obu torów i tylko tam można zmienić tor (skręt w prawo przecina 1 tor, prosto 2, w lewo 3). Ślepy koniec drogi dwukierunkowej ma węzeł na osi i przejścia tor „tam” → oś → tor „z powrotem” (`deadEnds`) – jedyne miejsce zawracania. Punkty pracy (`stops`): postój przed gniazdem w alei na osi, miejsce w buforze / na polu wysyłki na torze po stronie lokacji, stanowiska wózków i naczepy na osi ślepego końca. Trasy liczy A* (`pathing/astar.ts`) po czasie przejazdu, przelot przez cudzą aleję roboczą liczony drożej.
- **Aleje jednokierunkowe** (`pathing/graph.ts`, `pathing/aisles.ts`): pas alei roboczej ma `oneWay` (nieparzyste +1 = w prawo, parzyste −1), a graf ma krawędzie alei tylko w kierunku ruchu – A* sam wjeżdża od właściwej strony, a `aisleExitPath` wyjeżdża do przodu. To, czy wózek jest w alei, liczy `aisleAt` z pozycji.
- **Ruch na odcinkach – jak bloki na kolei** (`traffic/`, przepisy w DESIGN.md „Przepisy ruchu w hali”):
  - `traffic/cells.ts`: odcinki leżą na torach. Wokół każdego punktu przecięcia torów jest kratka skrzyżowania (±0,8 m wzdłuż obu torów, wspólna dla nich – krzyż dwóch dróg dwupasowych to 4 kratki, wlot alei roboczej 2). Reszta toru między kratkami to odcinki ≤ 3 m stykające się koniec do końca. Ślepy koniec ma odcinek zawracania. Wózek jest tam, gdzie jego środek.
  - `traffic/claims.ts`: kto trzyma który odcinek (`world.traffic`). Zgłoszenia przyznawane od najstarszego; kratki skrzyżowania razem z odcinkiem za nimi, w całości albo wcale.
  - `traffic/traffic.ts` co krok: wózek wjeżdża do grupy odcinków tylko razem z grupą za nią (jedno zgłoszenie, w całości albo wcale; kratek skrzyżowania nie trzyma się na zapas); zwalnia odcinki za sobą; odcinek pod wózkiem jest zawsze jego; kto nie dostał, staje przed grupą (faza `wait` z `waitFor`). Decyzje (postój, nowa trasa) zapadają najwcześniej `COMMIT_S` = 1 s po bieżącym kroku – UI rysuje do tej chwili, więc obraz się nie cofa. Reach truck pracujący na wysokości trzyma też odcinki alei w promieniu `SAFETY_ZONE_M`. Zaparkowany na stanowisku nie trzyma nic.
  - Zabezpieczenie: zakleszczenia (`deadlocks`) po 3 s rozwiązuje objazd (`detour` w `systems/vehicles.ts`). Przy zmianie planu wózek jedzie dalej przed siebie – w środku drogi nie zawraca. Po zadaniu w alei, której wylot jest skrzyżowaniem, wyjeżdża poza nie (`safeExit`).
  - Podgląd w UI: przyciski „Drogi” (tory), „Trasy” i „Odcinki” (`render/cellOverlay.ts`: zajętość kolorami).
- **Przydział zadań:** zadania według priorytetu, potem najstarsze. Każde dostaje najbliższy wolny wózek wymaganego typu albo wózek wskazany przez gracza (`preferredVehicleId`). Wózek w wąskiej alei (z pozycji, `aisleAt`) nie jest wolny. Dwa filtry:
  - Zadanie rozładunku ma `appointmentId` i bierze je tylko paleciak z tym samym `assignedAppointmentId`.
  - Reach truck z `roles` bierze tylko zadania tych typów (`wms/roles.ts`, komenda `setVehicleRoles` w `systems/vehicles.ts`). Zadanie z `preferredVehicleId` omija role.
  - Reach truck najpierw dostaje zadanie w alei, do której nikt nie jedzie; do jednej wąskiej alei mają pracę najwyżej 2 reach trucki naraz (`MAX_PER_AISLE`, kompletatorzy się nie liczą), kolejny czeka na inną pracę zamiast stać w kolejce.
  - Zadanie kompletacji (`requires.equipment = 'orderPicker'`) liczy odległość od pierwszego przystanku.
- **Plac** (`systems/yard.ts`): TIR jeździ po prostych odcinkach (`polylineDrive` w `movement/motion.ts`, bez grafu wózków), tym samym planem ruchu w czasie co wózki. Jazda tyłem to faza z `reverse`, czyli przód odwrócony względem kierunku ruchu. Etapy TIR-a: `arriving → gate → waiting → toParking/parked → toDock → docked → leaving → gone`, a z portierni także `toExternal → external → returning → arriving` (parking zewnętrzny i wezwanie). Dyspozytor (`dispatchMode`, `closedDocks` w świecie) i komendy gracza (`assignDock`, `setDockOpen`, `setDispatchMode`) są w tym samym pliku. Kolejność podsystemów: plac → przyjęcia → wysyłki → uzupełnianie → demo → wózki.
- **WMS** (`wms/`, `systems/inbound.ts`): przyjęcia tworzą awizacje, palety na naczepie, zadania rozładunku i rozlokowania oraz prowadzą kontrolę. Status dostawy: `planned → yard → atDock → unloading → checked → closed`. Na początku kroku przyjęcia zwalniają paleciaki (pusta naczepa, `unloadHeld`), przydzielają wolne TIR-om czekającym najdłużej (`dockedAt`) i anulują otwarte zadania rozładunku TIR-ów bez paleciaka. Komendy gracza `startUnload`, `holdUnload` i `resumeUnload` są w tym samym pliku. Reguły stref (`wms/zones.ts`) są wspólne z generatorem zapasu startowego. Komunikaty dla gracza zbiera `ChangeTracker.notice()`, a worker wysyła je jako `notice`.
- **Wysyłki** (`systems/outbound.ts`, `worldgen/orders.ts`, `wms/picking.ts`): plan doby (zamówienia, trasy, fale), puszczanie fal (automat lub gracz: `releaseWave`, `setWaveMode`), przydział doków WZ, zadania kompletacji dla zamówień puszczonych tras (po jednym na paletę wysyłkową, z rezerwacją miejsca na polu), dobranie braków co 10 min, statusy zamówień i tymczasowy odjazd o cut-off. Trasy odjechane ponad 12 h temu znikają ze stanu.
- **Zadanie kompletacji** (`createPickTask` w `systems/tasks.ts`, `startPickTask` w `systems/vehicles.ts`): ma listę przystanków (`Task.picks`). Plan to jazda → skan → faza `pick` (zdarzenie `pick` z `stopIndex`) dla każdego przystanku, potem odłożenie na pole. Paleta wysyłkowa powstaje przy starcie zadania. Kilka przystanków w alei to jeden przejazd w kierunku ruchu.
- **Uzupełnianie** (`systems/replenishment.ts`): co 10 s przegląda lokacje kompletacyjne; stan minus kartony z niezrobionych przystanków (`PickStop.done`) ≤ min → zadanie `replenish` (priorytet 3) przez `createMoveTask`. `moveTargetProblem(..., replenish)` pozwala jechać na zajętą półkę swojego SKU, a przy `put` resztki przechodzą na nową paletę (`mergeLeftovers` w `vehicles.ts`). Komenda `setPickThresholds`.
- **Plan ruchu w czasie:** każda czynność wózka (jazda, skan, podnoszenie, widły, opuszczanie) to faza z czasem startu i końca (`movement/motion.ts`). Silnik i UI liczą pozycję tą samą funkcją `sampleMotion` – silnik dla kroku, UI dla każdej klatki – więc ruch jest płynny przy x1 i x60, a obraz zawsze zgadza się z symulacją. Skutki w świecie (pobranie, odłożenie palety) dzieją się w chwili końca fazy.
- **Komunikacja z UI:** po starcie worker wysyła raz cały świat (hala, lokacje, SKU, palety), a potem co ok. 150 ms lekką migawkę: zegar, wózki z planami ruchu, zadania, awizacje, fale, trasy, streszczenia zamówień (bez linii) i delty – tylko palety i lokacje zmienione od poprzedniej migawki oraz palety usunięte ze świata (`removedPallets`, `ChangeTracker` w `engine.ts`). Interfejs wysyła polecenia gracza jako komendy; odrzucona komenda wraca jako `notice`.
- **Granica:** nic w `src/sim/` nie importuje Reacta, PixiJS ani API przeglądarki poza tym, co jest w Web Workerze.

## Struktura katalogów

```text
src/
  sim/                 # czysty TypeScript, zero Reacta
    model/             # typy (types.ts)
    systems/           # inbound, putaway, replenishment, picking, outbound, workforce, economy
    wms/               # reguły, generowanie i przydział zadań
    pathing/           # graf alei, A*
    traffic/           # odcinki, zajmowanie, zakleszczenia
    worldgen/          # generator hali, SKU, kontraktu
    engine.ts          # pętla kroków, czas, seed
    worker.ts          # wejście Web Workera
  render/              # PixiJS: plan hali, palety, ludzie, wózki
  ui/                  # komponenty React: panele, raporty, ustawienia
  store/               # Zustand: migawka stanu + komendy
  save/                # IndexedDB, eksport i import JSON
docs/
  DESIGN.md            # projekt gry: procesy, magazyn, mechaniki, plan
  ARCHITECTURE.md      # ten plik
```
