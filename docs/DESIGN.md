# Symulator magazynu – projekt gry

Realistyczny symulator dużego centrum dystrybucyjnego FMCG w centralnej Polsce. Gracz jest kierownikiem operacyjnym, a nie magazynierem: projektuje układ, ustawia reguły systemu WMS, planuje ludzi i reaguje na problemy, a symulacja wykonuje pracę.

Powiązane: [ARCHITECTURE.md](./ARCHITECTURE.md) · model danych: [`src/sim/model/types.ts`](../src/sim/model/types.ts)

## Założenia

- **Scenariusz startowy:** centrum dystrybucyjne sieci handlowej (spożywka, chemia, napoje). Na wejściu całe palety od producentów, na wyjściu mieszane palety do sklepów według tras.
- **Rola gracza:** kierownik operacyjny. Nie przesuwa palet ręcznie, tylko decyduje, kto, co, gdzie i kiedy.
- **Technologia:** React + TypeScript, bez backendu i bez kont. Wchodzisz i grasz, zapis w przeglądarce (IndexedDB) z eksportem do pliku.
- **Na później:** mniejsze magazyny, e-commerce, operator 3PL z wieloma klientami, chłodnia, publiczne wydanie.

### Zasady realizmu

1. Każda czynność trwa: jazda, podniesienie wideł, skan, owinięcie palety folią. Nic nie dzieje się natychmiast.
2. Towar fizycznie zajmuje miejsce. Lokacja ma wymiary i nośność, a paleta wymiary i wagę.
3. Wyzwania wynikają z przepływu towaru (spóźniony TIR, pusta lokacja, korek w alei), a nie z losowych misji.
4. Słownictwo jak w prawdziwym polskim magazynie: awizacja, WZ, PZ, SSCC, kompletacja, rezerwa.
5. Liczby w tym dokumencie są przybliżone i służą jako punkt startowy do kalibracji, a nie jako dane źródłowe.

## Jak działa magazyn

Każdy magazyn robi to samo w tej samej kolejności: przyjmuje towar, odkłada go na miejsce, a potem kompletuje i wysyła. Całą pracę ludzi i wózków zleca system WMS w postaci zadań.

```
Przyjęcie → Kontrola → Rozlokowanie → Rezerwa
                                         ↓
Wysyłka ← Pakowanie ← Kompletacja ← Uzupełnianie
```

| Proces | Co się dzieje | Kto i czym | Co może pójść źle (materiał na rozgrywkę) |
| --- | --- | --- | --- |
| Awizacja | Przewoźnik rezerwuje okno czasowe na dostawę, a klient przesyła listę towaru (awizo). | Biuro magazynu, system awizacji | TIR spóźniony albo bez awiza, za dużo dostaw w jednym oknie |
| Przyjęcie | Rejestracja na bramie, przydział doku, rozładunek na bufor przyjęć. | Ochrona, dyspozytor placu, operator paleciaka | Brak wolnego doku, kolejka na placu, pełny bufor |
| Kontrola | Porównanie z awizem: ilość, uszkodzenia, partia, data ważności. Etykieta SSCC na paletę, dokument PZ. | Kontroler ze skanerem | Rozbieżności, uszkodzona paleta, krótka data, spory o wymianę palet EUR |
| Rozlokowanie (putaway) | WMS wskazuje lokację, operator odwozi paletę i skanuje lokację, potwierdzając ruch. | Operator reach trucka | Brak wolnych lokacji, paleta za wysoka lub za ciężka na wskazane miejsce |
| Składowanie | Palety stoją w rezerwie (wyższe poziomy) albo w lokacjach kompletacyjnych (poziom 0). | – | Przeterminowanie, blokada jakościowa, uderzony regał wyłączony z użycia |
| Uzupełnianie (replenishment) | Gdy w lokacji kompletacyjnej spada stan poniżej minimum, zadanie zdjęcia palety z rezerwy na dół. | Operator reach trucka | Kompletatorzy stoją przed pustą lokacją, zmiana nie wyrabia się z trasami |
| Kompletacja (picking) | Zbieranie kartonów do zamówienia sklepu na paletę wysyłkową według ścieżki z WMS. | Kompletator z wózkiem kompletacyjnym i terminalem | Pomyłki, korki w alejach, niska wydajność nowych ludzi |
| Pakowanie i konsolidacja | Kontrola, owinięcie folią, etykieta wysyłkowa, odstawienie na pole trasy. | Kontroler, owijarka | Zbyt wysoka lub niestabilna paleta, brak miejsca na polach odkładczych |
| Wysyłka | Załadunek w kolejności odwrotnej do rozładunków na trasie, dokumenty WZ i CMR, podpis kierowcy. | Operator paleciaka, biuro | Przekroczony cut-off, brakująca paleta, zła kolejność załadunku |
| Zwroty | Palety i towar wracają ze sklepów: ocena, na stan albo do utylizacji. | Magazynier zwrotów | Zalegające zwroty, zajęte miejsce |
| Inwentaryzacja | Pełna raz w roku albo ciągła (cykliczne liczenie lokacji). | Inwentaryzatorzy | Różnice stanów, wstrzymanie strefy na czas liczenia |

### Słownik pojęć

| Pojęcie | Znaczenie |
| --- | --- |
| WMS | System zarządzania magazynem: zna każdą lokację i paletę, tworzy i przydziela zadania. |
| SKU | Indeks towarowy, np. konkretny sok 1 l w kartonie po 6 sztuk. |
| SSCC / LPN | Unikalny numer palety z kodem kreskowym. Paleta jest śledzona po nim w całym magazynie. |
| Lokacja | Adresowane miejsce składowania, np. `B-07-023-2-1`. |
| Rezerwa | Zapas na wyższych poziomach regałów, z którego uzupełnia się lokacje kompletacyjne. |
| Lokacja kompletacyjna | Miejsce na poziomie 0, z którego kompletator bierze kartony. |
| FIFO / FEFO | Najpierw wydaje się towar przyjęty najwcześniej / z najkrótszą datą ważności. |
| Analiza ABC | Podział SKU według rotacji: szybko rotujące (A) składuje się blisko wysyłek. |
| Fala (wave) | Paczka zamówień puszczona do kompletacji razem, np. wszystkie trasy z wyjazdem o 14:00. |
| Cut-off | Godzina, do której trasa musi być skompletowana i załadowana. |
| PZ / WZ / CMR | Przyjęcie zewnętrzne, wydanie zewnętrzne, międzynarodowy list przewozowy. |
| Dok | Brama z rampą i pomostem przeładunkowym, przy której staje naczepa. |

## Startowy magazyn

Hala klasy A o powierzchni ok. 40 000 m² i wysokości 12 m w świetle, z przepływem przelotowym. Przyjęcia odbywają się po jednej stronie hali, wysyłki po przeciwnej, a między nimi stoją regały wysokiego składowania. Wszystkie liczby są przybliżone, do kalibracji.

| Parametr | Wartość startowa |
| --- | --- |
| Powierzchnia hali | ok. 40 000 m² (start: 240 × 140 m, ok. 33 600 m²) |
| Doki | 16 przyjęć + 24 wysyłki |
| Regały | 6 poziomów: poziom 0 = kompletacja, poziomy 1–5 = rezerwa |
| Miejsca paletowe | ok. 30 000 |
| Asortyment | ok. 3 000 SKU |
| Przyjęcia dziennie | 60–80 TIR-ów, po ok. 33 palety EUR |
| Wysyłki dziennie | ok. 100 tras do sklepów |
| Załoga na zmianę | 80–120 osób, praca na 3 zmiany |

### Cel wydajności (2.12.2026)

**Cel: średnio ok. 2000 palet na dobę na przyjęciu i tyle samo na wysyłce** (ok. 60 TIR-ów dostaw, ok. 110 tras po 18–19 palet). Dziś gra jedzie na ok. 520 palet (¼ hali), więc cel to `?ruch=4`.

- **Skąd:** rezerwa ma ok. 24 600 miejsc (80% zapełnienia = ok. 19 700 palet). Dane użytkownika dla takiej hali: 1400–2800 palet na dobę (42–85 TIR-ów). To 7–14 dni zapasu – typowe dla centrum dystrybucyjnego FMCG.
- **Dlaczego 2000, a nie 2300** (na tyle policzony jest zapas startowy): poniedziałek ×1,25 i losowe ±10% dają przy średniej 2000 najwyżej ok. 2750 palet, pod górną granicą 2800. Zostaje zapas na sezon i zakłócenia.
- **Kolejność prac:** najpierw proces (podstrefy, doki WZ), potem flota i ludzie pod cel, na końcu ruch wózków.

**Próba sufitu (2.12, pełna obsada 6 RT / 4 PT / 18 KP, automat, 72 h):** ×1,25 wszystko na czas; ×1,5 na seedzie 3 na czas, na seedzie 5 trasy się spóźniają i zaległość rośnie. Sufit ok. 45–50 tys. kartonów (700–850 palet wysyłki) na dobę. Wąskie gardło: **podstrefa A1** (najszybszy towar, limit 3 KP) – czeka w niej 130–160 kompletacji, a reszta KP stoi; KP zajęte ok. 50% doby, RT ok. 60%. Przy ×2 i ×3 symulacja zwalnia z godziny na godzinę (błąd wydajności do znalezienia).

**Wydajność grup przy 100% obłożenia** (tempo z próby ×1 – godziny z zadaniem, z dojazdami; 22,5 h pracy wózka na dobę):

| Grupa | Tempo | Max na dobę | Potrzeba przy 2000 palet (85% obłożenia) |
|---|---|---|---|
| Kompletacja (18 KP) | 244 kartony / h | ok. 99 tys. kartonów (×2,8) | ok. 30 KP na zmianę |
| Reach trucki (6 RT) | 6,7 min na paletę przyjęcia (z jej uzupełnieniem) | ok. 1200 palet (×2,3) | ok. 12 RT |
| Paleciaki (4 PT) | ok. 104 palety / h | ponad 4000 palet | 4–6 (tyle, ile TIR-ów naraz pod rampą) |
| Biuro (3 osoby) | ok. 20 min na trasę | ok. 200 tras | 2–3 na zmianę |
| Brama | 4 TIR-y / h, 6–22 | 64 TIR-y | wystarczy na średnią, w poniedziałek za mało |
| Doki WZ (24) | trasa trzyma dok ok. 12 h (od puszczenia fali) | szczyt już dziś 22 z 24 | dok tylko do załadunku, pola odkładcze osobno |

### Strefy hali

| Strefa | Rola |
| --- | --- |
| Plac manewrowy i parking TIR | Kolejka naczep czekających na dok, brama z ochroną |
| Doki i bufor przyjęć | Rozładunek i odstawienie palet do kontroli |
| Strefa blokad (kwarantanna) | Towar z rozbieżnościami, uszkodzony albo zablokowany jakościowo |
| Regały wysokiego składowania | Rezerwa na górze, kompletacja na poziomie 0 |
| Strefa szybkorotujących (A) | Najbliżej wysyłek, krótkie ścieżki kompletacji |
| Strefa chemii i aerozoli | Oddzielona ze względów bezpieczeństwa |
| Pola odkładcze wysyłek | Jedno pole na trasę, konsolidacja przed załadunkiem |
| Zwroty i palety puste | Sortowanie zwrotów, magazyn nośników (palety EUR, skrzynki) |
| Ładowarnia | Akumulatory wózków, czas ładowania |
| Biuro i socjal | Dokumenty, awizacje, szatnie, przerwy |

### Lokacje i adresacja

Adres lokacji ma format `strefa-aleja-kolumna-poziom-pozycja`, np. `B-07-023-2-1`. Belka regału ma typowo 2,7 m i mieści 3 palety EUR (1200 × 800 mm) wzdłuż. Lokacja ma wysokość i nośność, więc nie każda paleta zmieści się wszędzie.

- **Strefy regałów:** A – szybkorotujące, najbliżej wysyłek; B – reszta asortymentu; C – chemia i aerozole w wydzielonym bloku. Każda strefa numeruje swoje aleje od 01.
- **Kolumny:** patrząc w kierunku przepływu (od przyjęć do wysyłek), lewa strona alei ma kolumny nieparzyste (001, 003…), prawa parzyste (002, 004…). `B-07-023` to 12. gniazdo po lewej stronie 7. alei strefy B.
- **Gniazdo** (`B-07-023`) to belka między słupami widziana z góry. Mieści 6 poziomów × 3 pozycje, czyli 18 lokacji. Na planie hali klika się gniazda, a lokacje wybiera w panelu.
- **Poziomy:** maks. wysokość palety 180 cm na poziomie 0, 170 cm na poziomach 1–4, 150 cm na poziomie 5; nośność 1000 kg na miejsce.
- **Hala startowa:** strefa B 20 alei × 26 gniazd na stronę, A 20 × 12, C 3 × 20 – razem 1 640 gniazd i 29 520 miejsc paletowych (`src/sim/worldgen/config.ts`).

### Asortyment i zapas startowy

Generowane z seeda (`src/sim/worldgen/`), więc ten sam seed daje ten sam magazyn.

- **Katalog:** ok. 3 000 SKU w 6 kategoriach (napoje, spożywka sucha, chemia, aerozole, papier, kosmetyki). Nazwa = produkt + wariant + marka + opakowanie, np. „Sok jabłkowy Sadowit 1 l”; marki są wymyślone. Każde SKU ma wymiary palety (warstwy × kartony na warstwie), wagę kartonu i termin przydatności.
- **Rotacja i ABC:** obrót ma „długi ogon” – ok. 30% SKU (klasa A) robi 80% ruchu palet, napoje i spożywka częściej trafiają do czołówki. Łącznie ok. 2 300 palet dziennie, tyle co 70 TIR-ów na przyjęciu.
- **Slotting (od 3.12):** w strefie A najszybsze SKU idą po kolei przez podstrefy i aleje – pierwsza aleja A1, A2, A3, A4, potem druga aleja A1… (najpierw jedna strona alei, potem druga), najbliżej wysyłek. Wcześniej „najszybsze najbliżej” upychało czołówkę w A-01 i A-02 (A-01 miała 30–54 h pracy na dobę przy ×4, A-20 3 h).
- **Slotting (zasada ogólna):** każde SKU ma jedną lokację kompletacyjną na poziomie 0. Chemia i aerozole tylko w strefie C, klasa A w strefie A, reszta w B; w strefie najszybsze SKU najbliżej wysyłek.
- **Zapas:** pełne palety w rezerwie, proporcjonalnie do rotacji (A ok. 6 dni sprzedaży, B 12, C 25), razem ok. 80% zapełnienia, żadna aleja ponad 92% – zostaje miejsce na przyjęcia. Rezerwa leży możliwie blisko lokacji kompletacyjnej (ta sama aleja, potem sąsiednie). Na lokacji kompletacyjnej stoi napoczęta paleta z najstarszą partią.
- **Palety:** numer SSCC (18 cyfr z cyfrą kontrolną GS1), partia i data ważności; paleta trafia tylko tam, gdzie mieści się wysokością i wagą.
### Sprzęt

| Sprzęt | Do czego | Uwagi |
| --- | --- | --- |
| Paleciak elektryczny | Rozładunek, załadunek, krótkie przewozy | Nie podnosi wysoko |
| Wózek wysokiego składowania (reach truck) | Rozlokowanie i uzupełnianie na wysokich poziomach | Potrzebuje alei o szerokości ok. 3 m |
| Wózek kompletacyjny z platformą | Kompletacja kartonów z poziomu 0, często 2 palety naraz | Kompletator stoi na platformie |
| Wózek czołowy | Cięższe palety, plac | Szeroka aleja, nie wjeżdża między regały |
| Owijarka | Foliowanie palet wysyłkowych | Wąskie gardło przy dużym ruchu |
| Terminal ze skanerem | Potwierdzanie każdego ruchu w WMS | Bez skanu WMS nie wie, że paleta się ruszyła |

Wózki wymagają operatorów z uprawnieniami UDT, okresowych przeglądów i ładowania akumulatorów. Każdy z tych wymogów jest osobnym ograniczeniem w grze.
**Czasy pracy wózka wysokiego składowania** (`src/sim/movement/reachTruck.ts`): jazda 3 m/s aleją główną i 1,8 m/s wąską aleją roboczą, z ładunkiem ok. 15% wolniej, ok. 1,5 s na każdy zakręt; podnoszenie wideł 0,55 m/s bez ładunku i 0,4 m/s z ładunkiem, opuszczanie 0,5 m/s; wysunięcie wideł z pobraniem lub odłożeniem palety ok. 8 s, skan lokacji ok. 2 s; maks. wysokość podnoszenia 10,5 m (najwyższa belka jest na 9,85 m). Przełożenie palety z rezerwy do rezerwy trwa zwykle 1,5–3 minuty, czyli ok. 25–35 palet na godzinę.

**Flota i start gry od 3.12.2026:** gra startuje na ruchu ×4 (ok. 2000 palet na dobę) z flotą 13 RT, 6 PT, 26 KP i pełną obsadą (człowiek na każdy wózek na każdej zmianie, 3 osoby w biurze) – decyzja użytkownika: „teraz wszystko na full”, zmniejszać będziemy później. `?ruch=1` – flota 6/4/18, `?obsada=domyslna` – mniej ludzi. Flota z czasów czynności zmierzonych w grze (RT 243 s na rozlokowanie, 207 s na pełną paletę, 191 s na uzupełnienie; KP 20,7 s na karton ze wszystkim; PT 33–35 s na paletę), ok. 22,5 h pracy wózka na dobę i 15% zapasu (`worldgen/world.ts`, `fleetFor`). Postoje na planie dla największej floty: KP co 2 m (26), RT co 4 m naprzeciw co drugiego KP (13), PT po 3 przy PZ i WZ; parking TIR na 24 miejsca. Limit KP w podstrefie 4 (przy 3 × 8 podstref dwóch KP nie miało pracy). Próba ×4, 48 h, seedy 5 i 3: RT nadążają (bufory w nocy puste, postojowe przyjęć ok. 0), gardłem zostają doki i pola WZ (24–48 puszczonych tras czeka na dok).

**Flota startowa (do 3.12):** 6 reach trucków (postój RT, stanowiska z ładowaniem), 2 paleciaki (postój PT przy rampach, pod buforem) i 18 wózków kompletacyjnych (postój KP). Postoje KP i RT to jeden parking przy biurze: pas wzdłuż hali z dwoma wjazdami (z lewej alei głównej i łącznikiem z dolnej), KP na odgałęzieniach w górę, RT w dół. Paleciak (`movement/equipment.ts`) jeździ jak reach truck, ale widły unosi tylko o kilkanaście centymetrów – bierze palety z naczepy i z podłogi. Wózek kompletacyjny wozi jedną paletę wysyłkową i zbiera kartony z poziomu 0. Każdy wózek ma własne stanowisko na ślepym odgałęzieniu, poza trasami przejazdu.

Liczebność floty wynika z obrotu w skali ok. 1/4 pełnej hali (18 TIR-ów zamiast 70): ok. 35 tys. kartonów na dobę przy ok. 135 kartonach na godzinę pracy kompletatora i ok. 1000 ruchów reach trucków dziennie (rozlokowanie i uzupełnianie).

### Przepisy ruchu w hali

Ruch wózków działa według tych zasad (`src/sim/pathing/graph.ts` – graf pasów, `src/sim/traffic/` – odcinki). Stan: działają punkty 1–8 i 10, z omijaniem stojącego z punktu 3 (`src/sim/systems/overtake.ts`).

**Graf pasów (jak tory):** każdy pas to osobny tor w grafie. Droga dwukierunkowa ma dwa tory (prawy pas w każdą stronę), aleja robocza jeden. Tory stykające się na rozwidleniach przecinają się; w punkcie przecięcia jest kratka skrzyżowania i tylko tam można zmienić tor. Punkty przecięcia leżące bliżej siebie niż kratka (1,6 m), np. wylot alei tuż obok pasa pola wysyłki, mają jedną wspólną kratkę. Skręt w prawo przechodzi przez 1 kratkę, prosto przez 2, w lewo przez 3. Wjazd na skrzyżowanie tylko ze wszystkimi kratkami swojego manewru i odcinkiem za nimi; kratek nie trzyma się na zapas. Odcinki na torze stykają się koniec do końca. Zawracanie tylko na końcu ślepej drogi. Miejsce pracy na drodze dwukierunkowej (paleta w buforze, pole wysyłki) leży na torze po stronie lokacji. Wózek wjeżdża na odcinek tylko wtedy, gdy ma też odcinek za nim (jeden wolny odcinek przed sobą). Gdyby mimo to wózki czekały na siebie w kółko, po 3 s jeden z nich jedzie objazdem – ten o najniższym numerze, którego objazd zaczyna się od wolnych odcinków (3.12: objazd prosto w inny zajęty odcinek tylko przenosił koło, a wózek co kilka sekund brał objazd z powrotem; ten sam dzień – poprawka, przez którą objazd w ogóle ruszał: postój dokładany po sekundzie).

1. **Drogi.**
   - Aleje główne: dwa pasy, ruch prawostronny, każdy pas w jedną stronę.
   - Aleje robocze (między regałami): jeden pas, jednokierunkowe – nieparzyste w prawo, parzyste w lewo (tak idzie wężyk kompletacji; aleje B-xx i A-xx o tym samym numerze leżą w jednej linii).
   - Pas przy doku przyjęć (bufor): jeden tor środkiem, jazda w obie strony. Między rzędami palet jest 1,6 m posadzki – miejsce na jeden wózek (paleciak 0,9 m, reach truck 1 m), więc nie ma dwóch pasów ani zawracania: w drugą stronę wózek jedzie tyłem. Zasada jak na szlaku jednotorowym: wjazd na tor tylko z całą drogą do miejsca pracy (albo do zjazdu z toru) – wszystkie odcinki naraz albo wcale. Paleciak kursuje naczepa → miejsce w buforze → naczepa i na aleję główną wyjeżdża dopiero po rozładunku; reach truck wjeżdża po paletę, gdy jego droga nie zachodzi na drogę paleciaka, inaczej czeka na alei głównej. Paleciak stawia palety od strony alei głównej, a reach truck bierze najpierw najstarsze (też od strony alei), więc zwykle pracują obaj naraz i się nie mijają.
     **Jeden RT w pasie (5.12, zasada użytkownika):** reach truck w pasie trzyma wszystkie odcinki od skrzyżowania do swojej palety, aż z pasa wyjedzie – po wjeździe oddaje tylko skrzyżowanie, więc ruch aleją główną idzie dalej. Następny RT do tego pasa staje przed skrzyżowaniem (na alei głównej, chwilowy korek jest w porządku) i wjeżdża, gdy pas się zwolni; kolejka: kto pierwszy, ten pierwszy. PT i RT nadal mogą pracować w pasie naraz. Bez tego RT po wjeździe oddawał drogę za sobą, drugi RT stawał na skrzyżowaniu, a ten w pasie nie miał którędy wyjechać (seed 5, trasy „na czas”, 10:38 – stanęła cała hala).
   - **Nowy plan na skrzyżowaniu (5.12, zasada użytkownika):** wózek, który dostaje nowe zadanie (albo nową trasę), będąc na skrzyżowaniu, najpierw z niego zjeżdża tak, jak planował – do pierwszego węzła za tym skrzyżowaniem – i dopiero stamtąd jedzie do nowego celu. Skrzyżowanie dostał na przejazd w starym kierunku; skręt z jego środka w zajęty pas zostawiał go stojącego na skrzyżowaniu (wolny RT-09 dostał paletę z PZ-16 w połowie skrzyżowania).
   - Pola odkładcze wysyłek: na razie jak aleje główne, dwa pasy (do przemyślenia przy załadunku, etap 7).
2. **Odcinki.** Każdy pas jest podzielony na odcinki po ok. 3 m. Na odcinku jest naraz jeden wózek. Wózek wjeżdża na odcinek tylko wtedy, gdy jest wolny – inaczej staje przed nim. Najechanie ani przejazd przez inny wózek nie są możliwe.
3. **Wyprzedzanie i omijanie.**
   - Wyprzedzanie jadącego: zakazane wszędzie.
   - Omijanie stojącego (`systems/overtake.ts`):
     - tylko na drogach dwukierunkowych (aleje główne, pasy przy dokach), lewym pasem: zjazd tuż przed stojącym, powrót tuż za nim;
     - omija się tylko wózek, który postoi dłużej: pracuje albo czeka na wjazd do alei, do której omijający nie jedzie. Nie omija się kogoś, kto czeka na to samo (ta sama kolejka, ta sama kratka), jadącego ani reach trucka z podniesionymi widłami;
     - manewr dopiero po 3 s czekania za stojącym;
     - cały manewr zajmowany w całości albo wcale: odcinki lewego pasa od zjazdu do powrotu i odcinek powrotu na własnym pasie. Na lewym pasie nikogo nie może być; jadący z przeciwka staje przed zajętym odcinkiem;
     - przez skrzyżowanie tylko na wprost (kratki zajmowane razem z manewrem);
     - najwyżej 2 stojące wózki naraz (ok. 10–12 m);
     - stojący, który ruszy w trakcie, czeka przed odcinkiem powrotu (jest już zajęty);
     - gracz: przełącznik „Omijanie stojących” w karcie floty (domyślnie włączony);
     - manewr to jedna faza jazdy: zjazd na lewy pas na 2,5 m, jazda nim prosto, powrót na 2,5 m; środek omijającego wraca na swój pas 3,5 m przed środkiem ostatniego omijanego (najdalej 7 m – dalej pod prąd się nie jedzie). Gdy miejsce powrotu wypada w kratce albo w strefie dojazdu do niej, manewr obejmuje też te kratki i odcinek toru za nimi, żeby wózek nie stanął w trakcie powrotu. Dalsza trasa musi iść prosto tym samym pasem co najmniej do miejsca powrotu – kto skręca wcześniej, nie omija;
     - zajęcie: grupa manewru i grupa za nią są zajmowane od razu, w chwili decyzji; gdy czegoś brakuje, wózek zostaje przy starym planie i czeka dalej. W trakcie manewru wózek nie dostaje nowego zadania (nie przerywa się mu jazdy pod prąd).
   - W alejach roboczych ani wyprzedzania, ani omijania (za wąsko: 3 m alei, wózek ok. 1–1,3 m, odstęp BHP ok. 0,5 m).
4. **Skrzyżowania.** Pole skrzyżowania to osobny odcinek. Na skrzyżowanie wjeżdża tylko ten, kto ma wolny odcinek za nim – na skrzyżowaniu się nie stoi. Pierwszeństwo według kolejności zgłoszenia; przy remisie jadący aleją główną przed wyjeżdżającym z alei roboczej.
5. **Aleje robocze.** Kto nie może wjechać (pierwszy odcinek alei zajęty), czeka na alei głównej przed wlotem – inni mogą go ominąć. Wyjazd zawsze do przodu, drugim końcem alei; bez cofania.
6. **Strefa bezpieczeństwa.** Reach truck, który podnosi, odkłada albo ma widły wysoko, zajmuje oprócz swojego także sąsiednie odcinki alei (ok. 5 m w obie strony). Przed rozpoczęciem pracy trzyma strefę tylko wtedy, gdy ma też całą drogę do miejsca pracy (czekający na wjazd jej nie trzyma).
7. **Postoje.** Pracujący wózek zajmuje swój odcinek. Wolny wózek zjeżdża na swoje stanowisko – nie stoi na alei ani na skrzyżowaniu.
   - Zadanie kończy się w chwili odłożenia palety (albo odstawienia skompletowanej). Wózek jest od razu wolny, także w alei: nowe zadanie przerywa wyjazd i powrót, a bez zadania wyjeżdża z alei do przodu i jedzie na stanowisko.
   - Najwyżej 3 wózki (dowolnego typu) z pracą w jednej alei roboczej, w tym najwyżej 2 reach trucki. Kompletator liczy się w alejach, w których ma jeszcze przystanki. Rozlokowanie nie ma limitu i nie zajmuje miejsca w limicie innych (3.12: KP stały, bo aleję „zapełniły” reach trucki z rozlokowaniem). Zadania do pełnej alei WMS nie wydaje – czeka w kolejce. **Dlaczego:** aleje są jednokierunkowe, więc zapchane sąsiednie aleje z łącznikami tworzyły zamknięte koło czekania (np. A-01 → aleja główna → A-02 → środkowa droga).
8. **Zawracanie** tylko na skrzyżowaniu, nigdy w alei roboczej ani w środku alei głównej. Na jednym torze (pas przyjęć) zamiast zawracania jazda tyłem.
9. **Prędkości:** aleja główna 3 m/s, aleja robocza 1,8 m/s, z ładunkiem ok. 15% wolniej, zwolnienie na zakręcie.
10. **Zajmowanie z wyprzedzeniem.** Wózek zajmuje odcinki kilka sekund przed wjazdem, a gdy musi czekać, postój jest planowany przed odcinkiem – obraz nie „cofa się” przy dużym przyspieszeniu.

Na później: gdy aleja robocza ma co najmniej 3,5 m szerokości, wózek kompletacyjny może ominąć stojący wózek kompletacyjny (nigdy reach trucka). Szerokość alei będzie decyzją gracza w edytorze układu (etap 11): szersze aleje to mniej korków, ale mniej regałów.

## Przyjęcie towaru (etap 5)

### Plac i dyspozytor (etap 5c-1)

- **Plac przed halą** (po lewej, za ścianą z dokami PZ) obejmuje drogę, bramę z portiernią, aleję placu, parking na 24 TIR-y (od 3.12, wcześniej 12) i plac manewrowy przed dokami (`layout.yard`).
- **Droga TIR-a:**
  1. wjeżdża drogą i staje przy portierni (rejestracja ok. 2 min). Rejestruje się jeden TIR naraz, a kolejni czekają w kolejce na pasie wjazdowym, w razie potrzeby aż na drodze;
  2. jedzie pod przydzielony dok albo czeka na parkingu;
  3. ustawia się na placu manewrowym i cofa do rampy;
  4. po dokumentach PZ odjeżdża.

  Palety pojawiają się na naczepie dopiero przy rampie. TIR to ciągnik z naczepą, a pasek ładunku na naczepie maleje w trakcie rozładunku.
- **Dyspozytor placu, tryb automatyczny:** najpierw punktualni, potem bardzo spóźnieni (ponad 1 h po początku okna); w każdej grupie według przyjazdu. Zwykle przydziela pierwszy wolny dok, a w ok. 25% przypadków inny wolny. Dok jest dla TIR-a gotowy dopiero wtedy, gdy w buforze przy nim zmieszczą się wszystkie jego palety (z awiza): bufor mieści jeden ładunek, więc kolejny TIR podjeżdża, gdy reach trucki rozwiozą większość poprzedniego, a gdy nie nadążają, TIR-y czekają na parkingu (komunikat dla gracza). Portiernia liczy dok jako miejsce na placu, gdy jego bufor przyjmie pełną naczepę (33 palety). Ręczne „Podstaw pod dok” tej zasady nie pilnuje – gracz decyduje; przy pełnym buforze reszta palet czeka na naczepie.
- **Dyspozytor placu, tryb ręczny:** TIR-y czekają na parkingu, aż gracz wskaże dok.
- **Decyzje gracza w każdym trybie** (zakładka „Przyjęcia”): wskazanie doku wybranemu TIR-owi („Podstaw pod dok”), otwieranie i zamykanie doków, przełączanie trybu dyspozytora. Zamknięty dok kończy obsługę obecnego TIR-a, ale nie dostaje nowego.
- **Przyjazdy przed czasem (5c-1b):** ok. 25% kierowców przyjeżdża 1–4 h przed oknem. Portiernia wpuszcza każdego, dla kogo jest wolne miejsce: dok albo stanowisko parkingu. TIR wczesny (ponad 30 min przed oknem) musi jednak zostawić miejsce dla wcześniejszych awizacji, które przyjadą, zanim on zwolni swoje (ok. 1,5 h). Dostaje dok, gdy wolnych doków starczy też dla nich; inaczej czeka na parkingu i punktualni wjeżdżają pod rampę przed nim. Na parking zewnętrzny jedzie dopiero wtedy, gdy wcześniejsze awizacje zajęłyby wszystkie doki i stanowiska parkingu.
- **Parking zewnętrzny:** pozostali jadą na parking zewnętrzny (poza naszym terenem, nie widać ich na planie) i czekają na wezwanie. Automat wzywa ich po kolei, gdy jest pora i miejsce, a gracz może wezwać wybranego przyciskiem „Wezwij na plac”. Dojazd zajmuje 10–15 min, potem krótka kontrola na bramie (30 s).
- **Dwa pasy i dwa szlabany:** aleja placu ma pas wjazdowy (prawy, na północ) i wyjazdowy, a przy portierni stoją dwa szlabany.
- **Uproszczenie:** kolizji TIR–TIR na placu jeszcze nie pilnujemy.

### Serie dostaw i stały dok (zasady ustalone 3.12.2026)

Zastępują „pierwszy wolny dok / 25% losowo” automatu. Gracz dalej podstawia, gdzie chce – przydział tylko podpowiada.

1. **Stały dok z kolejności awizacji.** Awizacje dnia po kolei (według okna) dostają doki po kolei: AW nr 1 → PZ-01 … nr 16 → PZ-16, nr 17 znowu PZ-01 itd. 16 awizacji to **seria**. Dok przydzielony widać przy TIR-ze (portiernia, parking, lista przyjęć).
2. **Kolejka na doku.** TIR serii k+1 podjeżdża pod swój dok dopiero wtedy, gdy był już TIR serii k z tego doku (stał pod rampą) i dok jest wolny. Wcześniej czeka na parkingu wewnętrznym.
3. **Spóźnialski.** Dok trzyma kolejkę dla TIR-a poprzedniej serii do 60 min po początku jego okna. Potem traci kolejkę: następny podjeżdża, a spóźniony dostaje pierwszy dok, który się zwolni.
4. **Zamknięty dok:** jego awizacje przechodzą do kolejki sąsiedniego otwartego doku.
5. **Parking wewnętrzny dla automatu 50/50:** 6 stanowisk dla dostaw, 6 dla TIR-ów tras. Parking zewnętrzny dopiero, gdy dla TIR-a nie ma ani jego doku teraz, ani miejsca w jego połowie parkingu.
6. **Rozładunek dopiero po rozlokowaniu poprzedniej dostawy (automat).** TIR może już stać pod rampą, ale automat nie daje mu paleciaka, dopóki w buforze tego doku jest choć jedna paleta poprzedniej dostawy. Reach trucki kończą zaczęty PZ (podział RT między dostawy z 2.12 zostaje). Gracz może kazać rozładowywać wcześniej („Rozładuj teraz”) – jego ryzyko.
7. **Podpowiedź w okienku doku:** w nagłówku wolne miejsca w buforze i ile palet ma TIR pod rampą – gracz od razu widzi, czy już puścić paleciak.

### Paleciaki przy TIR-ach i role wózków (etap 5c-2)

**Zmiana zmiany przy rozładunku z kontrolą (3.12, błąd zgłoszony przez gracza):** paleciak, który rozładowuje i kontroluje, stoi przy palecie zamiast wracać na postój – ale schodzący ze zmiany nie bierze już następnej palety, a wózek przejmuje się tylko na postoju, więc PT stał w nieskończoność ze starym człowiekiem. Teraz schodzący kończy sprawdzaną paletę i zjeżdża na postój: gdy ktoś z nowej zmiany czeka bez wózka, przejmuje go i wraca do tego samego TIR-a z tym samym trybem kontroli; gdy nikt – paleciak oddaje TIR-a w całości (rozładunek i kontrolę) i gracz daje inny.

- **Paleciak pracuje przy jednym TIR-ze**, aż opróżni naczepę. Potem wraca do puli. Do jednego TIR-a można przypisać kilka paleciaków.
- **TIR przy rampie czeka na paleciak.** Rozładunek rusza dopiero, gdy TIR dostanie paleciak. Automat (zawsze, w obu trybach dyspozytora placu) daje wolny paleciak TIR-owi, który najdłużej stoi przy rampie. Przy 2 paleciakach naraz rozładowują się najwyżej 2 TIR-y.
- **Decyzje gracza** (zakładka „Przyjęcia”, rozwinięty TIR przy rampie):
  - „Rozładuj teraz: PT-xx” stawia wskazany paleciak przy tym TIR-ze, także zabierając go innemu. Wózek najpierw dowozi paletę, którą właśnie wiezie, a TIR bez paleciaka czeka na następny wolny.
  - „Wstrzymaj” zabiera paleciaki, a automat nie wraca do tego TIR-a, dopóki gracz nie kliknie „Wznów”. Kontrola i rozlokowanie palet już zdjętych z naczepy trwają dalej. Wstrzymany TIR trzyma dok.
- **Role reach trucków** (karta „Flota”, wybrany wózek): „rozlokowanie” i „przeniesienia”, domyślnie obie. Role są wyłączne: wózek bez roli nie weźmie takiego zadania, nawet gdy stoi. Ręczne „Przenieś paletę” ze wskazanym wózkiem omija role. Gdy żaden reach truck nie robi rozlokowania, gra pokazuje ostrzeżenie.

### Przebieg przyjęcia

1. **Awizacje** (`worldgen/appointments.ts`): plan na dobę z seeda, ok. 18 TIR-ów (1/4 pełnej hali, w równowadze z wysyłkami), w oknach przyjęć gracza; domyślnie (od 1.12) o 7 i 8 po 3 TIR-y, 9–14 po 2, 14–18 po 1, o 6 i w nocy nic. **Przyjęcia otwierają się z pierwszym oknem dnia** (pierwsza godzina z liczbą > 0): kto przyjedzie wcześniej, czeka poza terenem – gracz go nie widzi – a o otwarciu wszyscy zjeżdżają na portiernię po kolei co 2 min (poranny szczyt, komunikat „Przyjęcia otwarte… za bramą czekało N TIR-ów”). Spóźnionych i godzin z zerem w środku dnia to nie dotyczy; TIR-ów tras (wysyłki) też nie. Dostawa to 1–6 SKU jednej kategorii (chemia osobno), razem 26–33 palety, dobrane według rotacji. TIR przyjeżdża zwykle od 15 min przed do 45 min po początku okna, a ok. 10% spóźnia się o 1–2,5 h.
2. **Plac i dok:** TIR dostaje dok od dyspozytora placu albo od gracza (patrz wyżej). Na naczepie (lokacja `PZ-03`, 33 palety) pojawiają się palety z nowymi SSCC i świeżą partią.
3. **Rozładunek:** paleciak przypisany do TIR-a (patrz 5c-2) zdejmuje palety na pas buforowy przed dokiem (36 miejsc na podłodze, od strony naczepy: jeden ładunek i mały zapas), najpierw od strony alei głównej.
4. **Kontrola:** stanowisko przy doku, jedna paleta naraz, ok. 45 s (skan, porównanie z awizem, etykieta). Rozbieżności i uszkodzenia dojdą w etapie 11 (realizm).
5. **Rozlokowanie** (`wms/putaway.ts`): WMS wskazuje rezerwę według reguł stref (chemia w C, klasa A w A, reszta w B) możliwie blisko lokacji kompletacyjnej SKU. **Miejsce wskazuje w chwili, gdy reach truck bierze paletę** (jak terminal po skanie palety; zmiana 30.11 w etapie 10b): ta sama aleja co miejsce kompletacji, a gdy w niej nie ma miejsca – sąsiednia, potem dalej. **Od 2.12 (zasady użytkownika) zajętości alei nie patrzy i rozlokowanie nie ma limitu alei** (ani 2 reach trucków, ani 3 wózków w ogóle) – dostawa się nie rozprasza, a korek w alei to ryzyko gracza, który przydziela wózki. *Wcześniej WMS omijał aleję z 2 RT i towar się rozłaził.* **Automat** dzieli reach trucki z rolą rozlokowania po równo między dostawy z paletami, według kolejności przyjazdu (przy 6 RT: 1 dostawa – wszystkie, 2 – po 3, 3 – po 2, 4 – 2+2+1+1, 6 – po jednym, dalsze czekają; najpóźniejsze najdłużej). Wózek zmienia dostawę tylko bez palety na widłach i bierze palety tylko swojej dostawy; uzupełnianie ma pierwszeństwo. Ręcznie gracz przydziela, jak chce. Do tej chwili zadanie ma tylko podgląd miejsca – bez rezerwacji, a podglądy palet się nie nakładają. *Wcześniej WMS liczył też zadania czekające w kolejce, więc dostawa rozłaziła się po 2 palety na aleję, coraz dalej od kompletacji (wypatrzył użytkownik).* Paletę odwozi reach truck. Gdy nie ma miejsca, paleta czeka w buforze, a gracz dostaje komunikat.
6. **Odjazd:** po sprawdzeniu wszystkich palet ok. 10 min na dokumenty PZ, potem dok się zwalnia.

Priorytety zadań: uzupełnianie 3, rozładunek 2, rozlokowanie 1, ręczne przeniesienia 0. Gracz może wskazać wózek do ręcznego przeniesienia, a zadanie czeka wtedy na ten wózek.

## Kompletacja i uzupełnianie (etap 6)

### Zamówienia, trasy i fale (6a)

- **Zamówienie sklepu (od 3.12):** każdy towar ma średnie zamówienie sklepu na falę – udział w obrocie całego katalogu razy budżet sklepu. Szybki towar (średnio ≥ 1% palety) sklep zamawia **pełnymi paletami**, rzadziej (losowo, średnio tyle samo) – reach truck wiezie paletę z rezerwy prosto na pole. Reszta kartonami, a wolny ogon po 4 kartony, nie w każdej fali. Przy ×4: 19,5–25 tys. linii mix i 1670–1850 palet mix na dobę, 560–950 pełnych palet (dane użytkownika dla magazynu wysokiej rotacji: 12–30 tys. linii, 1000–1800 palet mix). **Dlaczego:** dawniej budżet sklepu dzielono tylko między wylosowane 25–60 SKU – czołówka dostawała 2–5 razy za dużo (czekolada ok. 100 palet na dobę zamiast 26), ogon 15% tego, co powinien; A1 dusiła się pracą, której nie powinno być.
- **Dostawy (od 3.12):** indeksy na TIR-ze losowane według rotacji w paletach (nie w kartonach), palety dzielone z wagą rotacja / szansa wylosowania. Wcześniej czekolada przychodziła 5 razy częściej, niż schodziła, a ogon 3 razy rzadziej.

- **Plan doby** (`worldgen/orders.ts`, od etapu 8b z kontraktu – sekcja „Rytm dnia”): 28 stałych tras do sklepów w regionach centralnej Polski, każda 3–5 sklepów, w trzech falach. Zamówienie sklepu ma 25–60 linii (SKU losowane według rotacji). Łączny popyt w skali tygodnia jest równy przyjęciom, żeby magazyn był w równowadze.
- **Fale:** fala to trasy jednej fali kontraktu (poranna, dzienna, wieczorna) z jednego dnia. Automat puszcza ją w chwili spływu zamówień. W trybie ręcznym (zakładka „Wysyłki”) fala czeka na gracza.
- **Pojedyncza trasa:** gracz może puścić jedną trasę bez reszty fali („Puść trasę”, np. pilną albo żeby zająć wolnych kompletatorów). Towar rezerwuje się w chwili puszczenia, więc przed trasami fali, które jeszcze czekają. Fala z częścią tras puszczonych ma status „Część tras puszczona”; „Puść resztę” (i automat o godzinie fali) puszcza tylko trasy, które czekają.
- **Wstrzymanie trasy:** „Wstrzymaj kompletację” – kompletatorzy nie biorą niezaczętych palet trasy (ani reach trucki pełnych palet), a zaczęte (także stojące na P&D) jadą do końca. „Wznów” przywraca kolejkę.
- **Dok i pole odkładcze:** puszczona trasa dostaje wolny dok WZ, a pas przed nim (36 miejsc na podłodze – jedna naczepa i zapas, strefa adresowa `WZ`, jeden tor jak w buforze przyjęć) jest jej polem odkładczym. Gdy wszystkie doki są zajęte, trasa czeka. **Oddanie pola (2.12, obserwacja użytkownika):** załadowana trasa z pustym polem (nikt nic na nie nie wiezie) oddaje pole, choć jej TIR stoi jeszcze pod rampą z dokumentami – pole dostaje kolejna trasa i kompletuje na nie, a jej TIR czeka na parkingu, aż tamten odjedzie (komunikat „pod dokiem stoi jeszcze TIR trasy …”). *Wcześniej trasa trzymała dok średnio ok. 12 h, a samo pole stało puste w czasie dokumentów.*
- **Limity alei dla wózków (2.12):** uzupełnianie i pełna paleta na wysyłkę – najwyżej 1 reach truck w alei (było 2); przeniesienie – 2; ogólnie najwyżej 3 wózki dowolnego typu z pracą w alei (kompletujący liczy się w alejach, w których ma jeszcze przystanki) – chroni przed zakleszczeniem w koło; rozlokowania nie dotyczy żaden. **Karta wózka** pokazuje, dlaczego wolny wózek stoi: „aleja A-03 pełna (KP-04, RT-02)”, „w alei B-12 pracuje już RT-05”, „czeka na wolne P&D przed podstrefą A2”, „czeka na kontrolę palet dostawy …”.
- **Alokacja** (`wms/allocation.ts`): przy puszczeniu fali WMS rezerwuje dla każdej linii kartony ze stanu magazynu (półki kompletacyjne i rezerwa; palety w przyjęciu jeszcze się nie liczą), od trasy o najwcześniejszym cut-off. Zarezerwowanego towaru nie weźmie inne zamówienie. Czego nie ma, to od razu „brak w magazynie” – widać to w chwili puszczenia fali. Co 2 min WMS dokłada alokację liniom z brakiem, jeśli towar doszedł (np. z dostawy); w trwającej kompletacji dołożone kartony idą do dobrania. Kompletacja planuje tylko zaalokowane kartony.
- **Odjazd (tymczasowo, do etapu 7):** o cut-off trasa odjeżdża sama. Czeka tylko na palety już w drodze na pole, niezaczęta kompletacja przepada. Czego nie zebrano, zostaje w zamówieniu jako „nie pojechało”, z przyczyną: **brak w magazynie** (towaru nie było – sprawa klienta i dostawcy), **brak na półce** (czekało na dobranie, uzupełnianie nie zdążyło), **nie zdążyli** (towar był, kompletacji nikt nie skończył). Dwie ostatnie to wina magazynu – pod nie podepnie się ekonomia (kary, wskaźnik OTIF, etap 9).
- **Okno „Wysyłki”:** linie zamówienia nazywamy dla gracza „produktami” (podpowiedź wyjaśnia, że to linie). Przy trasie i w podsumowaniu dnia: brak w magazynie, do dobrania i „nie pojechało” z przyczynami. Klik w trasę rozwija sklepy, a klik w sklep z brakami – listę produktów: nazwa, zebrano/zamówiono, czego brakuje i dlaczego.

### Kompletacja (6b)

- **Podział na palety** (`wms/picking.ts`): WMS dzieli zamówienie sklepu na palety wysyłkowe do 150 cm ładunku i 600 kg. Chemia jedzie zawsze na osobnych paletach.
- **Strefy i podstrefy kompletacji** (`wms/pickZones.ts`): strefy A (szybkie, przy wysyłkach), B (standardowe), C (chemia) – tak, jak leży towar; paleta sklepu powstaje w jednej strefie (osobne palety z A, B i C; ok. +1 paleta na sklep względem wspólnej palety A+B). A i B są podzielone na podstrefy po kilka kolejnych alej: A1 = 1–5, A2 = 6–10, A3 = 11–15, A4 = 16–20 (od 3.12, po równo; wcześniej 1–4, 5–10, 11–14, 15–20), B1 = 1–7, B2 = 8–13, B3 = 14–20 (C bez podziału). Kompletator ma podstrefę i zbiera tylko w jej alejach, najwyżej 3 w podstrefie – limit 3 wózków na aleję nikogo nie blokuje. **Przekazanie palety (pick and pass):** paleta strefy przechodzi przez podstrefy po kolei; kompletator kończy swoją część i odstawia paletę na stanowisko przekazania (P&D) na wejściu do następnej podstrefy z przystankami tej palety, a kompletator tamtej podstrefy ją stamtąd podejmuje; ostatni wiezie ją na pole. Część palety, po której paleta jedzie dalej, rusza tylko wtedy, gdy na P&D jest wolne miejsce. Kierowca czeka na palety stojące na P&D do 30 min po cut-off; potem odjeżdża, a ich kartony liczą się jako „nie zdążyli”. **Automat** co 10 s rozdziela wolnych kompletatorów po podstrefach według czekającej pracy (szacunek: 6 s + 8 s przejazdu na przystanek, 4 s na karton, 2,5 min narzutu na część palety); gracz może przypiąć kompletatora do podstrefy w karcie floty albo w okienku podstrefy (klik w alejkę lub podpis podstrefy na planie – pokazuje czekającą pracę, P&D i kto tam pracuje). **Dlaczego:** limit 3 wózków na aleję liczy kompletatora we wszystkich alejach, w których ma jeszcze przystanki – paleta przez całą halę (a potem przez całą strefę) „rezerwowała” kilkanaście alej i pracowało ok. 3 kompletatorów na strefę, reszta stała.
- **P&D od 3.12:** stanowisko stoi tam, gdzie kończy się wężyk poprzedniej podstrefy (aleje nieparzyste kończą się na wschodzie): w B przy alei poprzecznej, w A na przemian – przed A2 i A4 przy alei głównej od strony pól wysyłek, przed A3 przy poprzecznej. **Zatoczka P&D w przepisach ruchu:** wjazd, praca przy palecie i wyjazd aż do odcinka za skrzyżowaniem to jedna grupa – pracujący trzyma skrzyżowanie przed zatoczką, następny czeka przed nim. Od strony pól kratka zatoczki jest sklejona z wylotem pola wysyłki; bez tej zasady KP wyjeżdżający z pola stawał w skrzyżowaniu, czekając na zatoczkę, a KP w zatoczce czekał na skrzyżowanie (zakleszczenie, seed 5, ×4, 11:01).
- **Aleje zamiast podstref (4.12.2026, pomysł użytkownika, zasady uzgodnione)** – zastępuje podstrefy opisane wyżej i niżej (zostają jako historia):
  1. **P&D przy każdej alei poza pierwszą** (do alei 1 nikt nie przekazuje): 4 miejsca (2 × 2) przy czole podwójnego regału tuż nad aleją, po stronie wjazdu – aleje są jednokierunkowe, więc nieparzyste mają P&D po lewej, parzyste po prawej, w A, B i C tak samo (40 stanowisk), bez wyjątków.
     **Dojazd do P&D (4.12, projekt użytkownika; zatoczki od alei głównej usunięte – przy pasie bufora przyjęć dzieliły z nim kratkę i zatkały ruch, seed 24, 7:35):**
     1. Dojazd jest z dwóch stron: z pierwszego odcinka alei k i z ostatniego odcinka alei k-1 (jej wyjazdu).
     2. Oba odcinki, od alei głównej do regałów (pas 5 m), mają jeden tor w obie strony i są blokiem na jeden wózek (`DriveLane.singleTrack` na końcówkach alej, `Track.aisleEnd`). Styk końcówki z aleją między regałami nie jest skrzyżowaniem.
     3. Wyjeżdżający z k-1 odstawia z ostatniego odcinka i wyjeżdża na aleję główną.
     4. Przyjeżdżający aleją główną wybiera bliższą stronę. Może wjechać pod prąd w ostatni odcinek k-1, ale tylko na ten odcinek (dalej aleja jest jednokierunkowa, więc graf innej drogi nie da). Odstawia, obraca się i wyjeżdża jak każdy wyjeżdżający z alei.
     5. Podejmujący z przystankami w k bierze paletę z pierwszego odcinka k i jedzie dalej aleją.
     6. Podejmujący, który jedzie gdzie indziej, bierze z dowolnej strony i wyjeżdża jak w pkt 4.
     Stronę wybiera wózek (`standNear` w `systems/vehicles.ts`): tę, przez którą droga do P&D i od niego do następnego miejsca jest krótsza. P&D ma dwa punkty postoju (`Location.access` z alei k, `accessAlt` z alei k-1), palety stoją między osiami obu alej.
  2. **Kompletator ma listę alej** (`Equipment.pickAisles`, klucze „A-07”), dowolnych; bierze pracę tylko z nich. Paleta dzieli się na części według alej (`Task.aisle`, `legs[].aisle`); kolejne aleje tego samego KP – jedzie dalej sam, na P&D tylko przy zmianie kompletatora.
  3. **Przekazanie:** na P&D alei, od której zaczyna się odcinek następnego; pełne → najbliższe wolne po drodze (aleje między ostatnią aleją odstawiającego a następną). Bierze pierwszy wolny KP przypisany do tej alei.
  4. **Najwyżej 3 KP przypisanych do alei** (domyślny limit KP alei; limity KP/RT ustawiane przez gracza – następny krok).
  5. **Podstrefy zostają jako gotowe grupy alej** (A1 = A-01…A-05 itd.): przyciski grup dają albo zabierają wszystkie aleje grupy naraz.
  6. **Automat** (debug, próby): co 3 min dzieli aleje każdej strefy na bloki sąsiednich alej o podobnej pracy, tyle bloków, żeby w bloku było najwyżej 3 KP; ludzi na strefy proporcjonalnie do pracy, najszybsi (wprawa na KP) na najcięższe bloki. Przenosi tylko wolnych.
  7. Prognoza i tempo liczą dalej po grupach alej.
- **Przejazd KP przez cudzą aleję (4.12, zasady użytkownika)** (`systems/shortcut.ts`, `PathOptions.throughAisles` w `pathing/astar.ts`): kompletujący planuje najkrótszą drogę w metrach tak, jakby wszystkie aleje były wolne – od razu w stronę celu (z B-08 do B-10 w dół, przez B-09). Przed wlotem alei, przez którą jedzie tylko przejazdem, sprawdza, czy jest pusta (nikt w niej nie stoi, nie trzyma odcinków, nie czeka na wjazd). Zajęta – liczy drogę od tego miejsca bez zajętych alej i jedzie dalej w tę samą stronę do następnej (B-11, B-13…); gdy wszystkie zajęte, objeżdża strefę aleją główną. **Dlaczego:** wcześniej plan omijał cudze aleje (kara ×2,5), więc KP z B-08 do B-10 ruszał w górę na objazd strefy, a dopiero skrót zawracał go przez B-07 – „kręcenie się w kółko”. Inne wózki dalej omijają cudze aleje karą. `aisleAt` nie liczy torów alei głównej (± 0,8 m od końca pasa alei) jako alei – wózek jadący aleją poprzeczną na wysokości osi alei nie „zajmuje” jej.
- **Powrót pod prąd we własnej alei (4.12, zasady użytkownika)** (`systems/againstAisle.ts`): KP skończył na końcu alei X i odstawił paletę na P&D przy tym końcu, a jego następne zadanie zaczyna się w tej samej alei X (pierwszy zbiór albo paleta na P&D przy wjeździe do X). Wtedy nie wyjeżdża na objazd, tylko cofa się aleją X pod prąd prosto do miejsca pierwszego zbioru – pod warunkiem, że nikt inny nie jest w alei (żaden jej odcinek nie jest cudzy, nikt nie czeka na wjazd). Wszystkie odcinki drogi zajmuje od razu, jednym zgłoszeniem; ktoś może potem wjechać do alei, ale staje przed jego odcinkami – kto pierwszy ruszył, ten pierwszy dojeżdża. Gdy ktoś był w alei pierwszy, KP wyjeżdża zgodnie z kierunkiem, bez prób. Tak samo przy kilku alejach przypisanych. W grafie każda aleja jednokierunkowa ma tor pod prąd (`Track.againstOf`, krawędzie `against`) po tych samych odcinkach; widzi go tylko trasa z `PathOptions.againstAisle`. W ruchu jazda pod prąd (`MotionPhase.against`) to jedna grupa odcinków aż do miejsca pracy, jak jeden tor w obie strony. **Dlaczego:** KP z jedną aleją po każdym odstawieniu na P&D objeżdżał strefę aleją główną albo cudzą aleją, żeby wrócić do siebie. Próba 3 h (automat, seedy 3/5/11/24): koło czekania 0 s, kartony bez zmian (50,1 / 54,4 / 51,7 / 48,0 tys.), pod prąd 10–21 razy – automat daje KP bloki 3–8 alej, więc ten przypadek jest u niego rzadki; u gracza, który przypisuje KP do jednej alei, będzie częsty.
- **Ramki podstref** na planie: fioletowe (`#7c4dff`), przełącznik „Podstrefy” na pasku nad halą (chowa ramki i podpisy, klik w alejkę wtedy nie otwiera podstrefy).
- **Stanowiska P&D (do 3.12)** (`worldgen/warehouse.ts`): przy alei poprzecznej (między B i A), po stronie swojej strefy (P&D strefy B na zachód, przy regałach B; strefy A na wschód, przy regałach A – w próbach o kilka punktów lepiej niż wszystkie po jednej stronie), przy czole regału między ostatnią aleją jednej podstrefy a pierwszą następnej – granice są dobrane tak (A po alejach parzystych, B po nieparzystych), że wężyk poprzedniej podstrefy kończy się wyjazdem na aleję poprzeczną, a następnej zaczyna wjazdem z niej. Każde ma 4 miejsca (2 × 2 palety) i zatoczkę: krótki ślepy wjazd z jednym torem. Wózek skręca w nią z dowolnego pasa, odkłada albo podejmuje paletę i wycofuje się – nie staje na jezdni i nie zawraca. **Dlaczego zatoczka:** P&D na jezdni alei poprzecznej (postój na pasie) dawało zatory w kółko – zawracający przy P&D i wjeżdżający czekali na siebie, a blokowanie odcinków przy P&D przenosiło problem na sąsiednie odcinki. Po prawej stronie A i lewej B do alei głównych dochodzą pasy pól wysyłek i bufora przyjęć, więc tam P&D zatykałoby skrzyżowania.
- **Wynik prób** (fale automatem, doba): seed 3 – pojechało 100% kartonów, seed 5 – 96,6% (reszta „nie zdążyli”). Przy trzech falach puszczonych naraz kompletatorzy pracują wszyscy przez pierwsze ok. 2,5 h; potem zostają dobrania najszybszego towaru w A1, które czekają na uzupełnienie półki i na wolny wjazd do alei (reach trucki uzupełniają w tych samych alejach).
- **Ścieżka:** przystanki idą wężykiem: strefa B, potem A, potem C; aleja po alei; w alejach nieparzystych w prawo, w parzystych w lewo.
- **Zadanie:** wózek bierze pustą paletę, na każdym przystanku skanuje lokację i zdejmuje kartony (ok. 6 s na przystanek + 4 s na karton), od najkrótszej daty (FEFO). Na końcu odstawia paletę na pole trasy. Kilka przystanków w jednej alei to jeden wjazd. Kompletator jedzie aleją jak inne wózki: w kierunku ruchu, za poprzednim, a za pracującym reach truckiem czeka poza strefą bezpieczeństwa.
- **Brak towaru:** kompletator nie czeka w alei (zablokowałby reach truckowi wjazd z towarem). Bierze, co jest, a resztę zapisuje jako „do dobrania”. Półka z dobraniem dostaje od razu pilne uzupełnienie. Co 2 min WMS sprawdza, ile z braków jest już na półce, i dopisuje tyle (także część braku) do niezaczętego zadania tego zamówienia albo zleca osobne zadanie dobrania. Osobne dobranie jedzie, jeśli się da, na paletę tego sklepu, która stoi już na polu i ma miejsce (wysokość i waga ładunku; najpierw najniższa): kompletator przekłada kartony i owija paletę od nowa (owijanie + 4 s na karton), a tej palety nikt w tym czasie nie ładuje. Nowa, mała paleta powstaje tylko wtedy, gdy żadna paleta sklepu na polu się nie nadaje (30.11: na seedzie 701821302 osiem dobrań na osobnych paletach dało trasie TR-0014 38 palet przy naczepie na 33). Wolny towar na półce to stan minus niezaczęte kompletacje tras o tym samym albo wcześniejszym cut-off. Kompletacje tras wyjeżdżających później go nie blokują (30.11: fala poranna na jutro, puszczona o 14:00, „zaklepywała” półkę i dobranie trasy wyjeżdżającej dziś wieczorem nie ruszało godzinami).
- **Pełna paleta** (`systems/outbound.ts`): linia na całą paletę producenta (a w rezerwie stoi pełna paleta tego towaru) nie idzie do kompletatora – reach truck wiezie paletę z rezerwy prosto na pole trasy (zadanie „pełna paleta”, priorytet jak uzupełnienie; robią je reach trucki z rolą „uzupełnianie”). Paleta liczy się jako paleta tego sklepu.
- **Szybkie towary na kilku miejscach** (`worldgen/stock.ts`, `systems/replenishment.ts`): każde miejsce kompletacyjne (pozycja na poziomie 0) mieści jedną paletę. Towar, który schodzi w ilości co najmniej 2 palet dziennie, dostaje 2 sąsiednie miejsca w tym samym gnieździe, a od 5 palet dziennie – całe gniazdo (3 miejsca); to kilkadziesiąt najszybszych towarów. Kompletator bierze ze wszystkich, stojąc w jednym miejscu (najpierw najstarsza data). WMS liczy miejsca towaru razem: gdy stan wszystkich, pomniejszony o zaplanowane kompletacje i dobrania, spadnie do (miejsca − 1) pełnych palet + min, reach truck stawia paletę na najmniej zapełnionym miejscu – kolejna paleta stoi już obok, zanim poprzednia się skończy. Na planie gniazdo z pustym miejscem ma obwódkę: **pomarańczową** (ostrzeżenie), gdy towar stoi jeszcze na sąsiednim miejscu – WMS liczy miejsca razem i uzupełni, gdy suma zejdzie do progu; **czerwoną** (alarm), gdy towaru nie ma na żadnym jego miejscu i kompletujący nic nie zbierze (decyzja użytkownika 30.11 – wcześniej czerwone było każde puste miejsce i wyglądało na awarię). Ręczne „Przenieś paletę” na miejsce kompletacyjne swojego towaru działa jak uzupełnienie automatu: także na zajęte miejsce, resztki przechodzą na nową paletę, a stara (także pusta) znika. Baner przenoszenia pokazuje miejsce kompletacyjne tego towaru z najmniejszym stanem (klik – idzie do gniazda), a w siatce gniazda miejsca kompletacyjne towaru mają podpis „kompletacja”. Gracz zmienia liczbę miejsc w panelu lokacji („Miejsca w gnieździe: 1 2 3”): dodać można tylko wolne miejsce w tym samym gnieździe, oddać – tylko puste. Bez tego fala opróżniała jedyną półkę najszybszego towaru szybciej, niż reach truck dowoził kolejną paletę (w próbach całodobowych ok. 7–9% kartonów „brak na półce”; z kilkoma miejscami poniżej 1%).
- **Na planie:** półka kompletacyjna bez kartonów ma czerwoną obwódkę.

### Liczenie kompletacji (6d)

`wms/pickForecast.ts` – tylko podpowiedź, nic nie blokuje (gracz decyduje).

- **Tempo podstrefy:** przy każdej skończonej części palety gra porównuje czas rzeczywisty z szacunkiem (przystanki, kartony, narzut) – średnia wygładzona, pojedynczy pomiar przycięty do 0,3–4. Przed pierwszym pomiarem 1,3 (próby dają 1,1–2,3: jazdy, czekanie w ruchu, P&D). Widać je w okienku podstrefy.
- **Praca trasy:** części palet w podstrefach razy tempo; zamówienia jeszcze bez zadań liczone z linii tak, jak WMS rozplanuje palety.
- **„Skończą ok. …”:** trasy robione są po kolei według cut-off. Koniec trasy = najwolniejsza podstrefa (praca do tej trasy / KP w niej) plus „ogon” – ostatnia paleta przechodzi jeszcze przez dalsze podstrefy swojej strefy (średnia część palety w każdej). KP rozdzielone jak u automatu (według pracy, najwyżej 3 w podstrefie, przypięci zostają). Zielone przed cut-off, czerwone po.
- **„Potrzeba N KP”:** najmniej KP, z którymi zdąży tyle tras, ile w ogóle da się uratować; trasy, których nie uratuje nikt, pokazane osobno („2 trasy nie zdążą”). Przy fali, która czeka: co, jeśli ją puścić teraz.
- **Trafność** (próby dobowe, seedy 5 i 3): zwykle ±20 min przy wyprzedzeniu 1–3 h.
- **Wąskie gardło:** A1 (najszybsze towary) ma w próbach 300–1000 min pracy przy limicie 3 KP, a B1 i B2 często po 1 KP. Podział A1 na mniejsze podstrefy odłożony (decyzja gracza 29.11).

### Uzupełnianie (6c)

- **Progi** (`systems/replenishment.ts`): min – gdy stan półki, pomniejszony o kartony, które zaplanowane kompletacje zaraz zabiorą, i o czekające dobrania, spadnie do min, WMS zleca uzupełnienie (z dobraniem – pilne, priorytet 4 zamiast 3). Puszczenie fali samo wywołuje więc uzupełnianie z wyprzedzeniem. Max – ile kartonów zmieści półka; paleta jedzie tylko wtedy, gdy stan + nowa paleta nie przekroczą max. Domyślnie min ≈ 30% palety, max = pełna paleta + min. Gracz zmienia progi w panelu lokacji kompletacyjnej.
- **Wybór palety:** z rezerwy, najkrótsza data (FEFO), przy równych datach najbliższa półce. Brak towaru w rezerwie → komunikat dla gracza.
- **Wymiana palety:** reach truck przywozi pełną paletę, resztki kartonów ze starej przechodzą na nową, a pusty nośnik znika (zwroty nośników w etapie 11, realizm).
- **Role:** reach truck ma teraz role „rozlokowanie”, „uzupełnianie” i „przeniesienia”. Gdy żaden nie robi uzupełniania, gra ostrzega.

### Do dopracowania

- **Układ hali (zmiany 29.11):** aleja główna po prawej stronie A została na miejscu, a reszta przesunęła się w lewo: 5 m posadzki między czołem regałów a osią alei głównej po lewej stronie B, po obu stronach alei poprzecznej i po prawej stronie A (miejsce na P&D i swobodny przejazd). Kwarantanna w lewym górnym rogu nad buforem, postój paleciaków przy ścianie z rampami, biuro i socjal w lewym dolnym rogu (od postoju PT do dolnej ściany).
- **Układ hali (druga zmiana 29.11):** dolna ściana podniesiona tuż pod strefę C (hala ma 140 m głębokości). Strefa C przesunięta w prawo, jej prawa krawędź jest na linii prawej krawędzi A (aleje C od x 86,2 do prawej alei głównej). Biuro i kwarantanna dosunięte do ścian w swoich rogach (część „dla oka”, wejście z zewnątrz). Parking KP i RT przy biurze, zwroty i palety puste w całym prawym dolnym rogu, pod polami odkładczymi.
- **Bezpiecznik postępu** na alejach głównych pozwala wózkowi po 20 s stania przejechać przez innego (w alejach roboczych już nie działa). Przy większej flocie zdarza się częściej – warto go złagodzić.

## Wysyłka (etap 7)

Zasady ustalone 29.11 (w budowie):

1. **Pole odkładcze** – lustro bufora przyjęć: 36 miejsc na dok, jeden tor do rampy; hala zwężona do 178 m. ✅
2. **Owijanie** – na razie ręczne: kompletator po odstawieniu palety na pole owija ją folią (60 s, stoi na pasie pola). Dopiero owinięta paleta jest gotowa do załadunku. Owijarka na stanowisku – później. ✅
3. **Droga i plac** – jeden wjazd do magazynu: portiernia zjeżdża niżej, pod linię dolnej ściany hali. Za portiernią skrzyżowanie: w górę na plac przyjęć (z parkingiem, jak dziś), w prawo droga dwukierunkowa pod halą, potem w górę wzdłuż prawej ściany do podjazdów pod doki WZ (bez parkingu). TIR wysyłkowy podjeżdża pod dok trasy ok. 1 h przed cut-off i wraca tą samą drogą przez portiernię. ✅ (droga; TIR trasy: wspólna kolejka do portierni, rejestracja 2 min, przyjazd 1 h przed cut-off albo od razu, gdy trasa dostanie dok później)
4. **Ładują paleciaki** – flota 4 PT: PT-01/02 rola „rozładunek” (postój przy PZ), PT-03/04 „załadunek” (postój pod polami wysyłek); gracz zmienia role w karcie floty. **Jeden PT na TIR-a** (jak przy rozładunku): automat przypina wolny PT do TIR-a z gotowymi paletami (najpierw najwcześniejszy cut-off) i PT zostaje przy nim do odjazdu; oddaje go tylko, gdy stoi bez pracy, a inny TIR czeka z paletami i nie ma wolnego PT. Naczepa przy doku WZ to lokacja na 33 palety. ✅
5. **Kolejność załadunku** odwrotna do kolejności sklepów: ostatni sklep trasy pierwszy, w głąb naczepy. Załadunek rusza, gdy TIR stoi pod dokiem i na polu są palety kolejnego sklepu z tej kolejności – nie czeka na całą trasę, ale kolejności nie łamie (następny sklep, gdy poprzedni skompletowany i cały na naczepie). Przy „Odjazd teraz” palety, które zostały na polu, nie jadą – ich kartony to brak. ✅
7. **Trasa mieści się w jednej naczepie** (plan dnia, `worldgen/orders.ts`): generator szacuje palety sklepów jak WMS; powyżej 30 palet ostatnie sklepy wypadają z trasy. Gdy mimo to naczepa się zapełni – komunikat, a gdy trasa jest skompletowana, TIR jedzie z pełną naczepą sam, a palety z pola to brak (jak przy „Odjazd teraz”). Plan trasy to planista transportu u klienta; zbudowanie palet tak, żeby się zmieściły, to zadanie magazynu. **Dlaczego:** trasa z 34 paletami czekała w nieskończoność na ostatnią paletę. Do zrobienia: automat łączy niepełne palety sklepu na polu, zanim naczepa się zapełni.
8. **Zakładka „Wysyłki”:** pasek trasy niebieski w kompletacji (kartony), pomarańczowy w załadunku (palety na naczepie / palety trasy), zielony, gdy wszystko skompletowane i na naczepie albo trasa odjechała pełna, czerwony – odjechała niepełna.

Próba dobowa z załadunkiem: seed 3 – wszystko na czas, 100% pojechało; seed 5 – 100% pojechało, 9 tras po cut-off (wieczorem do 129 min – A1 przeładowana). Ruch (3 h, 4 seedy): 0 najechań, bez zakleszczeń.
6. **Odjazd** – cut-off to godzina planowana, nie twardy koniec. TIR odjeżdża po skompletowaniu i załadowaniu wszystkiego, także spóźniony (gra zapisuje spóźnienie w minutach – pod kary w etapie 9). Automat **nie** wypuszcza spóźnionego TIR-a sam; gracz (kierownik „stempluje” papiery) może kliknąć „Odjazd teraz”, gdy TIR stoi pod dokiem – TIR jedzie z tym, co ma (czeka tylko na paletę wiezioną właśnie na pole), reszta to brak. ✅ (do kroku z załadunkiem palety z pola znikają w chwili odjazdu; próba dobowa: seed 3 – 0 spóźnień, seed 5 – 5 tras spóźnionych o 25–99 min wieczorem, wszystko pojechało)
11. **Kolor doku WZ (3.12):** gdy TIR trasy stoi pod rampą, kwadrat doku ma kolor i literę etapu (jak PZ): W – szary, kompletacja trwa, nikt nie ładuje; Z – morski, ładują, kompletacja jeszcze trwa; G – czerwony, wszystko skompletowane, nikt nie ładuje (gracz ma dać paleciak); Ł – granat, wszystko skompletowane, trwa załadunek; D – żółty, dokumenty WZ (do zlecenia – dok dodatkowo miga – albo w biurze). `ui/routeDockStage.ts`.
9. **Dokumenty w biurze wysyłek** (`systems/paperwork.ts`, 29.11): po załadunku (albo po „Odjazd teraz”) TIR stoi pod dokiem, aż biuro zrobi plombę, WZ na każdy sklep, CMR i podpis kierowcy: **8 min + 3 min na sklep**. Paleciak od razu wraca do puli, a niezaczęta kompletacja przepada. Dokumenty robi **jedna osoba**, trasy czekają w kolejce. Bez priorytetu trasa trafia na koniec kolejki. Gracz może dać trasie priorytet **„Następna”** (staje zaraz za dokumentami robionymi teraz i za wcześniej oznaczonymi jako „Następna”) albo **„Pilne”** (biuro bierze ją od razu; przerwane dokumenty stają zaraz za nią i po wznowieniu idą od miejsca, w którym stanęły). „Odjazd teraz” nie pomija dokumentów. Cut-off liczy się do wyjazdu, więc kolejka i dokumenty wliczają się do spóźnienia. Prognoza „skończą o” porównuje koniec kompletacji z cut-off minus dokumenty trasy. Dokumenty PZ przy rozładunku zostają osobno (10 min, poza tą kolejką). Próba dobowa bez priorytetów gracza: seed 3 – 6 tras po cut-off (3–19 min, biuro z kolejką do 56 min wieczorem), seed 5 – 11 tras po cut-off (do 144 min), na obu 100% pojechało.
10. **Przyjazd TIR-a trasy** (`systems/yard.ts`, `worldgen/orders.ts`, 29.11): awizacja to godzina przed cut-off, a faktyczny przyjazd jest losowany w planie dnia. 25% przyjeżdża dużo wcześniej (1–4 h, był w pobliżu albo rozładował się blisko), 10% się spóźnia (30–90 min), reszta jest mniej więcej na czas (±20 min). Gracz zna tylko awizację, a po niej widzi „TIR spóźnia się”. Godzina rejestracji jest zapisywana (`truckArrivedAt`), żeby spóźnienie przewoźnika liczyć osobno od spóźnienia magazynu (kary w etapie 9). Po rejestracji TIR jedzie pod dok trasy, a jeśli trasa jeszcze go nie ma, pod wolny dok WZ, **także przed puszczeniem fali** (czeka pod rampą na palety). Gdy wszystkie doki WZ są zajęte, TIR staje na parkingu placu przyjęć (wspólnym z dostawami). TIR, który przyjechał ponad 30 min przed awizacją, zostawia **4 stanowiska w rezerwie dla punktualnych**. Gdy nie ma miejsca, portiernia rejestruje TIR-a i odsyła go na parking zewnętrzny. Dyspozytor doków WZ daje zwolniony dok najpierw trasie z najbliższym cut-off: TIR z parkingu jedzie od razu, a z zewnątrz jest wzywany (wraca po 10–15 min). Gracz może podstawić trasę pod wskazany wolny dok („Podstaw pod dok” w rozwiniętej trasie). Doki PZ i WZ są osobne.

12. **Bufor wysyłkowy WB i pole osobno od bramy (W1, zasady ustalone z użytkownikiem 3.12).** Pomiar przy ruchu ×4: brama była trzymana przez trasę 5–7 h (od puszczenia, przez kompletację, do odjazdu), fala dzienna czekała na dok ok. 8 h, drugiego dnia 66–81 ze 110 tras spóźnionych. Rozwiązanie: między strefą A a polami WZ stoi bufor – 24 pasy WB-01…24 po 36 miejsc, każdy na wysokości bramy WZ o tym samym numerze; między buforem a polami WZ biegnie dwukierunkowa aleja przeładunkowa (x 176,1, od alei górnej do dolnej). Hala ma 199,4 m.
    1. **Pole i brama osobno.** `Route.fieldId` – gdzie odkłada się palety trasy (WZ-n albo WB-n), `Route.dockId` – brama, pod którą stoi TIR.
    2. **Pole daje WMS przy puszczeniu trasy:** najpierw wolne pole przed bramą (od najniższego numeru), potem bufor WB. Bez wolnego pola trasa czeka („czeka na wolne pole odkładcze”). Pole wraca do puli po odjeździe trasy.
    3. **Bramę dostaje TIR przy przyjeździe.** Automat: trasa z polem WZ-n czeka na bramę WZ-n (nie bierze cudzej, żeby nie wozić palet przez pół hali; gdy WZ-n jest zamknięta – najbliższa wolna). Trasa z bufora WB-n: najpierw WZ-n, potem najbliższa wolna. Bez wolnej – parking. **Gracz może podstawić pod dowolną wolną bramę** – karta TIR-a podpowiada, gdzie leży towar trasy i która brama jest sugerowana (WZ-n na wysokości pola), a gdy brama jest inna niż pole – „wozimy z WZ-n”.
    4. **Brama jest wolna**, gdy nie stoi pod nią TIR (pole przed nią może należeć do innej trasy).
    5. **Paleciak ładuje z dowolnego pola pod dowolną bramę** – z bufora wyjeżdża na wschód, przez aleję przeładunkową.
    6. **Kolejność miejsc:** pole przed bramą od strony alei przeładunkowej (od wjazdu), bufor WB od wschodu – bliżej bram, paleciak ma krócej.
    7. **Drogi:** pasy WB i WZ jednotorowe; pas WB ma dwa wyloty (aleja główna i przeładunkowa). Pas jednotorowy to **dojazd, nie przejazd** – wózek wjeżdża w niego tylko, gdy w nim zaczyna albo kończy trasę (`pathing/astar.ts`); bez tego dwa wózki wjeżdżające z obu końców spotykały się czołowo. Zatoczek P&D ta zasada nie dotyczy (mają własną grupę wjazd–praca–wyjazd). Pasy jednotorowe na jednej osi (WB-n i WZ-n) nie są sklejane w jeden tor przez aleję przeładunkową. Przecięcie alei przeładunkowej między jej pasami (odcinek między węzłami dwóch pasów alei) to skrzyżowanie, nie wjazd w pas WZ-n (5.12): bez tego PT wyjeżdżający z WB-n mógł skręcić tylko w prawo (w dół) – ładując pod bramę wyżej (np. WB-05 → WZ-04), objeżdżał bufor aleją główną i górną.
    8. **Wyjazd z pasa WB (zasady użytkownika, 3.12, `traffic/throughLanes.ts`).** Kto ma kogoś za sobą w pasie albo kogoś, kto czeka na wjazd z jego strony (stronę liczymy po wylocie, którym tamten wjeżdża, a nie po miejscu, do którego jedzie), wyjeżdża drugim wylotem. Gdy w pasie nikogo nie ma, wózek „patrzy” ok. 5 m za oboma wylotami i wyjeżdża tam, gdzie wolno, a przy równym – krótszą drogą. Zasada działa przy planowaniu trasy i u wózka, który już czeka na wyjazd (zmienia stronę). Dwa wózki w pasie wyjeżdżają każdy na swoją stronę.
    9. **Pierwszeństwo na wylotach WB.** Jadący aleją prosto mają pierwszeństwo przed skręcającym do pasa i wyjeżdżającym z niego (`claims.ts`, `yields`). Jadący prosto wjeżdża na skrzyżowanie tylko razem z odcinkiem za nim – nie staje na nim i nie blokuje skręcającego. Zgłoszenie wjazdu skręcającego to jego „kierunkowskaz”: widzi je wózek w pasie (pkt 8).
    10. **Aleja przeładunkowa:** ograniczenie prędkości jak między regałami (1,8 m/s zamiast 3,0).
    11. **Objazd przy kole czekania zostaje na razie jako zabezpieczenie.** Próba bez niego (3.12, 12 h, 4 seedy) dała koła w dwóch innych miejscach: RT przy postoju RT (lewa aleja główna) i aleja przeładunkowa z pasami pól WZ. Usunąć go można dopiero po ustaleniu zasad dla tych miejsc.

**Puszczanie tras do kompletacji – pomiar (3.12), do decyzji.** Seed 5 i 3, ×4, 48 h, automat. Drugi dzień: bez limitu 77–84 tras spóźnionych (5600–6800 min), limit 28 tras naraz w kompletacji – 60 (2354 min), limit 20 – 73 (4129 min), **limit 12 – 32 (908 min) na seedzie 5 i 37 (1462 min) na seedzie 3**. Przy limicie 12 kompletacja prawie nie spóźnia; zostają dokumenty w biurze (kolejka przy fali porannej) i TIR-y czekające na bramę. Blokada pola WZ-n na czas załadunku cudzej trasy pod bramą n pogorszyła wynik (8439 min) – odrzucona.

**„Na czas” – wdrożone (4.12).** Tryb puszczania `onTime` (domyślny w grze gracza): po spływie zamówień WMS wpuszcza trasy według cut-off, gdy w kompletacji jest mniej tras niż limit (domyślnie 12, gracz zmienia 1–48). Trasa w kompletacji = puszczona, bez dokumentów, z niezebranym zamówieniem (wstrzymana też się liczy). „Puść teraz” – ponad limit. Tryb `manual` – puszcza tylko gracz; `auto` (debug, testy) – cała fala jak dawniej. Kolejność zadań KP była już według cut-off (puste aleje sortowały tylko reach trucki) – bez zmian. Pomiar dnia 1 (6–23, ×4, pełna obsada): seed 11 679→479 min spóźnień, seed 3 502→450, seed 24 283→271 – mniejszy zysk niż w dniu 2, bo fala dzienna dnia 1 jest puszczona w całości przed startem. Seed 5 „na czas” zwalnia od ok. 12:00 – do sprawdzenia (możliwy zator).

**Zakładka Wysyłki – układ „Etapy” (4.12).** Sekcje: Kompletacja, Następne do puszczenia, Załadunek i biuro, Odjechały (zwinięta); jedna linijka na trasę, szczegóły po kliknięciu. Wózki KP i okno doku: stałe wysokości wierszy, kafelki wózków stałej wielkości, rzędy przydziału zawsze na miejscu – nic nie skacze pod kursorem.

**Na później – naczepy podstawione (pomysł zaakceptowany przez użytkownika 3.12):** przewoźnik zostawia pustą naczepę pod bramą WZ wieczorem, magazyn ładuje ją na bieżąco prosto z kompletacji, a o 3–6 ciągnik tylko ją podpina i odjeżdża. Stosowane w Polsce przy wyjazdach nocnych; wymaga puli naczep i zapisu w umowie z przewoźnikiem. **Hala musi sobie radzić bez tego** – to nie może być warunek przepustowości. Pomysł: kontrakty do wyboru, a naczepy podstawione to jeden z zapisów kontraktu (inna cena, inne wymagania).

## Ludzie i zmiany (etap 8)

Pliki: `worldgen/staff.ts` (załoga, nauka), `systems/staff.ts` (zmiany, przerwy, tempo, komendy), zakładka „Ludzie” (`ui/PeopleTab.tsx`). Świat bez załogi (`crewRequired` niewłączone, np. w testach) działa jak dawniej.

1. **Człowiek siada na wózek.** Role i podstrefa zostają na wózku, bo to opis stanowiska pracy (`Equipment.operatorId`). Wózek bez człowieka stoi na postoju (na hali jest wyblakły) i nie bierze pracy. Nie liczy się też do podziału podstref, prognozy kompletacji ani do przypinania paleciaków do TIR-ów. Paleciak, z którego zszedł człowiek bez zmiennika, oddaje swojego TIR-a innemu.
2. **Zmiany 6–14, 14–22, 22–6.** Każdy pracownik ma stałą zmianę. Na jej początku automat (jak kierownik zmiany) sadza ludzi na wolne wózki według uprawnień: najpierw osoby z mniejszą liczbą uprawnień, a wózek wybiera ten, przy którym czeka praca (przypięty TIR, otwarte zadania, TIR dostawy przy rampie). Co 30 s osoba, której wózek stoi bez pracy na postoju, przesiada się na pusty wózek **tego samego typu**, przy którym praca czeka. Stanowiska ustawionego przez gracza automat nie rusza do końca zmiany. Gracz może zdjąć człowieka z wózka albo przesadzić go także w trakcie zadania. Wtedy wózek kończy zadanie, wraca na postój i dopiero wtedy następuje zmiana (do tego czasu nie bierze nowej pracy). Tak samo działa przesadzenie na wózek, który jest zajęty.
3. **Uprawnienia:** RT, PT, KP i biuro. Operator RT ma też PT. Część ludzi od paleciaków ma KP, a część kompletujących ma PT. Biuro ma tylko biuro. Ludzie z agencji mają tylko PT albo KP.
4. **Przekazanie zmiany:** schodzący kończy bieżące zadanie, odstawia wózek na postój i dopiero wtedy go oddaje. W tym czasie wózek nie bierze nowej pracy.
5. **Przerwy:** 2 × 15 min, pierwsza ok. 2,5 h, a druga ok. 5,5 h od początku zmiany (co najmniej 2 h po pierwszej). Na przerwie jest naraz najwyżej 1/3 grupy (typu wózka albo biura), ale zawsze co najmniej 1 osoba. Przerwa zaczyna się po skończeniu bieżącego zadania, a do tego czasu wózek nie bierze nowej pracy.
   - **Paleciak przy TIR-ze** z robotą (rozładunek: palety na naczepie; załadunek: TIR trasy pod dokiem, przed dokumentami) idzie na przerwę dopiero po skończeniu TIR-a. Między dwiema paletami przez chwilę nie ma zadania, więc wcześniej odchodził od naczepy w połowie (uwaga użytkownika 30.11).
   - **Postój zalicza przerwę:** wózek stoi bez zadania co najmniej 15 min, a pora przerwy jest najwyżej za godzinę (albo już minęła), więc przerwę liczymy jako odbytą. Kto nic nie robił przed przyjazdem TIR-a, nie idzie potem na przerwę w środku załadunku. Następną przerwę zalicza dopiero nowy kwadrans postoju. Dotyczy tylko wózków, biuro ma własną kolejkę.
6. **Tempo:** działa tylko na czynności ręczne, czyli skan, zdejmowanie kartonów i owijanie. Jazda i hydraulika zależą od wózka. Tempo własnego pracownika wynosi od 85% do 115%. Nowy pracownik i człowiek z agencji zaczynają od 70% i przez 10 przepracowanych dni dochodzą do swojego pułapu (agencja: 80–105%). Zmęczenie zabiera 1,5% tempa na godzinę od początku zmiany albo od ostatniej przerwy, najwyżej 5%. Na nocnej zmianie tempo jest niższe o kolejne 3%. Prognozy WMS liczą według normy, a odchyłkę widać w zmierzonym tempie podstrefy.
7. **Biuro wysyłek:** każda osoba w biurze robi naraz dokumenty jednej trasy. Kolejka zgłoszeń, „Pilne” i „Następna” działają jak wcześniej. „Pilne” przy kilku osobach przerywa ostatnią z obsługiwanych tras. Gdy nikogo nie ma w biurze (np. przerwa jedynej osoby), dokumenty stoją.
8. **Agencja – na jedną zmianę:** gracz zamawia 1–10 osób (PT albo KP) na wybraną zmianę. Przychodzą na najbliższy jej początek, który wypada co najmniej 2 h po zamówieniu, przepracowują tę jedną zmianę i odchodzą. Zamówienie można anulować, dopóki ludzie nie przyszli. Zakładka od razu pokazuje, kiedy przyjdą. Koszty dojdą w etapie 9.
8a. **Rynek pracy:** każdego dnia jest 6 kandydatów z różnymi uprawnieniami, stażem (połowa bez doświadczenia, czyli start od 70%) i pułapem tempa. Zatrudniony przychodzi od jutra na wybraną zmianę i zostaje na stałe. Zwolniony pracownik, który jest w pracy, odchodzi po bieżącej zmianie, a ktoś poza pracą od razu. Pensje dojdą w etapie 9.
9. **Przeniesienie na inną zmianę:** nowa zmiana zaczyna się od jej pierwszego początku po **11 h odpoczynku** od końca ostatniej przepracowanej zmiany. Kto jest w pracy, dokańcza bieżącą zmianę (np. z porannej na nocną przychodzi następnej nocy, a nie tego samego dnia). Kto jest poza pracą, przechodzi od razu, jeśli odpoczynek na to pozwala. Zakładka pokazuje, kiedy pracownik przyjdzie na nową zmianę.
10. **Załoga startowa** jest dobrana do rytmu dnia z etapu 8b (`DEFAULT_CREW` w `worldgen/staff.ts`): rano lżej, po południu i w nocy więcej kompletujących. Zwykły dzień ma się udać bez agencji. Pomyłki (`errorRate`) dojdą w etapie 11 (realizm).

## Rytm dnia: kontrakt, fale tras i okna przyjęć (etap 8b, 30.11)

Pliki: `worldgen/contract.ts` (kontrakt, tydzień, ilości i prognoza), `worldgen/orders.ts` (`generateWaveOrders`), `systems/outbound.ts` (`planWaves` – spływ zamówień), `worldgen/appointments.ts` (okna przyjęć), `ui/PlanPanels.tsx` (prognoza na 7 dni w „Wysyłkach” i „Ludziach”, okna w „Przyjęciach”).

**Dlaczego:** godziny tras i dostaw były losowane na każdą dobę (cut-off od 8 do 23), więc żadna obsada zmian nie mogła do nich pasować. W prawdziwym magazynie rytm dnia jest stały i znany z góry, a kierownik planuje ludzi pod niego. Seed losuje tylko to, co w realu jest niepewne.

**Kto co ustala (operator logistyczny – towar jest klienta, my go przechowujemy i kompletujemy):**
- **Rozkład tras** ustala klient (sieć sklepów) z magazynem i przewoźnikiem, w kontrakcie. Gracz go widzi, ale nie zmienia.
- **Zamówienia sklepów** spływają o stałych godzinach (sieć zamawia automatycznie, także w niedzielę).
- **Okna przyjęć dla dostawców** ustala magazyn, czyli gracz. Dostawcy zapisują się w wolne okna.
- **Obsadę zmian** planuje kierownik magazynu, czyli gracz (etap 8).

1. **Stała lista tras.** Kontrakt (z seeda) ustala 28 tras: 12 porannych, 6 dziennych, 4 południowe i 6 wieczornych (od 1.12; wcześniej 14 / 6 / – / 8). Każda ma stałe sklepy, stałą falę i stałą godzinę wyjazdu (cut-off). Te same trasy jeżdżą co tydzień, a z dnia na dzień zmienia się tylko ilość towaru.
2. **Trzy fale tras.** Każda fala to inne okno dostaw do sklepów:

   | Fala | Wyjazd (cut-off) | Zamówienia spływają | Część towaru dnia | Dla kogo |
   |---|---|---|---|---|
   | Poranna | 3:00–6:00 | dzień wcześniej o 14:00 | ok. 45% | dostawa przed otwarciem sklepu |
   | Dzienna | 10:00–13:00 | dzień wcześniej o 22:00 (sklep po zamknięciu) | ok. 20% | dalsze sklepy, dostawa w ciągu dnia |
   | Południowa (od 1.12) | 14:00–16:00 | tego dnia o 6:00 | ok. 15% | bliskie sklepy, dostawa po południu |
   | Wieczorna | 19:00–22:00 | tego dnia o 12:00 | ok. 20% | dostawa przy zamknięciu sklepu |

   Fala rusza do kompletacji w chwili spływu zamówień (automat). W trybie ręcznym puszcza ją gracz. Na kompletację jest 7–14 h.
3. **Co robi każda zmiana:**
   - **rano (6–14):** najwięcej przyjęć, od 6:00 kompletacja fali południowej, od 12:00 wieczornej, załadunek i wyjazdy fali dziennej, uzupełnianie półek;
   - **popołudnie (14–22):** reszta przyjęć, wyjazdy fali południowej, załadunek i wyjazdy fali wieczornej, od 14:00 kompletacja fali porannej;
   - **noc (22–6):** kompletacja fali porannej i dziennej, załadunek i wyjazdy fali porannej, uzupełnianie półek na rano. W nocy nie ma przyjęć.
4. **Tydzień (polskie realia).** W niedzielę sklepy są zamknięte, a ciężarówki mają zakaz ruchu w dni wolne od pracy, więc w niedzielę nie ma wyjazdów ani przyjęć. Zamówienia na poniedziałek rano spływają w niedzielę o 14:00 i kompletuje je noc z niedzieli na poniedziałek. Ilość towaru zależy od dnia tygodnia: poniedziałek i piątek są ciężkie, wtorek lekki, a sobota zwykła (np. pon ×1,25, wt ×0,9, śr ×1,0, czw ×1,05, pt ×1,2, sob ×1,0). Do tego dochodzi losowe ±10% z seeda.
5. **Prognoza.** Klient przysyła prognozę na 7 dni: ilość towaru na każdą falę każdego dnia, z błędem do ok. 10%. Gracz planuje według niej obsadę i agencję. Prawdziwe ilości poznaje w chwili spływu zamówień.
6. **Okna przyjęć.** Magazyn ustawia, ile TIR-ów dostawców przyjmuje w każdej godzinie. Na start jest 6:00–14:00 po 2 TIR-y na godzinę i 14:00–18:00 po 1 TIR-ze na godzinę. Gracz może to zmienić, a zmiana działa od następnego dnia, bo dostawcy już się zapisali. Dostawcy zapisują się w wolne okna, a ilość dostaw w skali tygodnia odpowiada wysyłkom, żeby magazyn był w równowadze. Spóźnienia i wczesne przyjazdy zostają jak dotąd.
7. **Co losuje seed:** kontrakt (trasy, sklepy, godziny – raz na grę), ilość towaru na każdy dzień i każdą falę, zamówienia sklepów (linie i ilości), które TIR-y tras i dostawców się spóźnią, ile palet i jakiego towaru przywiozą dostawcy. Godzin w ciągu dnia seed nie zmienia.
8. **Start gry:** poniedziałek **2:00**, w trakcie nocnej zmiany (decyzja użytkownika 30.11; wcześniej 6:00). Fala poranna (wyjazdy od 3:00) jest pomijana – do wyjazdu zostało mniej niż 3 h. Zamówienia fali dziennej spłynęły w niedzielę o 22:00 i nocna zmiana (8 KP) już je kompletuje, a wieczorna spłynie o 12:00. **Dlaczego:** przy starcie o 6:00 noc przed startem nie istniała, fala dzienna była niezaczęta i dwie pierwsze trasy odjeżdżały 30–50 min po cut-off. Od 2:00 noc z poranną zmianą kończą falę dzienną ok. 6:30–7:00. Kto przychodzi w trakcie zmiany (start gry, nowa osoba), nie ma zaległych przerw – zmęczenie liczy się od przyjścia (inaczej o 2:00 cała noc szła naraz na przerwę). Prognoza „potrzeba KP”: gdy KP jest mniej niż podstref z pracą, liczymy pracę rozłożoną na wszystkich KP (automat przerzuca ich tam, gdzie zostaje praca) – wcześniej taka trasa wychodziła „nigdy” i „potrzeba” rosła do 14–16.
9. **Załoga startowa** jest dobrana do tego rytmu tak, żeby zwykły dzień udał się bez agencji: rano 5 RT, 3 PT, 8 KP i 1 osoba w biurze; po południu 5 RT, 3 PT, 14 KP i 2 osoby w biurze; w nocy 3 RT, 3 PT, 8 KP i 2 osoby w biurze. Agencja jest potrzebna w dni szczytowe (poniedziałek, piątek, święta), które widać w prognozie.

**Próby (30.11):** 72 h od poniedziałku na seedach 3 i 5. Wszystkie kartony pojechały. Każde spóźnienie ponad 30 min (7 i 4 trasy) wynikało ze spóźnionego TIR-a przewoźnika (54–82 min po awizacji), a trasy były skompletowane przed cut-off. Kompletujący są zajęci średnio: rano ok. 2 z 8, po południu ok. 11 z 15, w nocy ok. 4–6 z 8. Ruch: 3 h na 4 seedach, 0 najechań.


## Mechaniki gry

Rdzeniem gry jest doba pracy magazynu w przyspieszonym czasie. Gracz planuje ją rano, śledzi w ciągu dnia, a wieczorem rozlicza wynik.

### Pętla rozgrywki

1. **Planowanie:** gracz widzi prognozę dostaw i zamówień na dziś, ustala obsadę zmian, zamawia ludzi z agencji i ustawia fale kompletacji.
2. **Dzień w ruchu:** czas biegnie z prędkością od x1 do x60. WMS tworzy zadania, a ludzie i wózki je wykonują.
3. **Reagowanie:** gracz przesuwa ludzi między procesami, zmienia priorytety, otwiera dodatkowe doki, decyduje o spóźnionym TIR-ze.
4. **Rozliczenie:** raport KPI, przychód i koszty doby, wnioski na kolejny dzień.

### Reguły WMS, które gracz konfiguruje

- **Rozlokowanie:** do jakiej strefy trafia SKU, jak grupować partie, czy szukać najbliższej lokacji, czy najlepiej dopasowanej.
- **Slotting (ABC):** które SKU dostają lokacje kompletacyjne blisko wysyłek. Wymaga okresowego przekładania towaru.
- **Uzupełnianie:** progi min/max lokacji kompletacyjnych, uzupełnianie z wyprzedzeniem przed falą.
- **Fale kompletacji:** które trasy razem i o której, względem godzin cut-off.
- **Priorytety zadań:** co ma pierwszeństwo, gdy brakuje ludzi (np. uzupełnianie przed rozlokowaniem).

### Ludzie

- Zmiany 6–14, 14–22, 22–6, przerwy, nadgodziny.
- Uprawnienia (UDT na wózki, kontroler, lider) i przydział do procesów.
- Wydajność indywidualna: nowi pracownicy są wolniejsi i robią więcej błędów, uczą się z czasem.
- Pracownicy własni i z agencji (drożsi, mniej doświadczeni), absencje, rotacja.

### Zdarzenia wynikające z przepływu

- Spóźnione lub nieawizowane TIR-y, kolejka na placu.
- Rozbieżności i uszkodzenia przy przyjęciu, krótkie daty ważności.
- Puste lokacje kompletacyjne, korki w alejach.
- Awarie wózków, rozładowane akumulatory.
- Uderzony regał wyłączony z użycia do przeglądu.
- Sezonowość: Wielkanoc, sezon grillowy, upały (napoje), grudzień.
- Inwentaryzacja roczna i liczenia cykliczne.

### Ekonomia

Etap 9 (30.11). Księga dnia (`economy/ledger.ts`) zbiera tylko liczniki zdarzeń, a złotówki liczy się z nich i ze stawek (`economy/rates.ts`). Dzięki temu zmiana stawki działa też wstecz, na raporty. Dzień to doba kalendarzowa gry (0–24): zdarzenie trafia do dnia, w którym się stało, a kara za trasę do dnia jej odjazdu.

- **Przychód (umowa z siecią sklepów):** przyjęcie palety 8 zł (liczone, gdy cała dostawa jest sprawdzona), składowanie 0,45 zł za paletę na dobę (stan magazynu na początku doby), kompletacja 0,38 zł za karton, który pojechał, wydanie palety 7 zł (paleta na naczepie odjechanej trasy). Kompletacja jest płatna od kartonu, bo praca rośnie z kartonami, a nie z paletami.
- **Kary (płaci ten, kto zawinił):**
  - **Spóźniona trasa:** 500 zł plus 150 zł za każdy rozpoczęty kwadrans. Termin to cut-off przesunięty o spóźnienie TIR-a przewoźnika względem awizacji (godzina przed cut-off). TIR 40 min za późno = magazyn ma 40 min więcej. Trasa po cut-off, ale w tym czasie, jest bez kary (w raporcie: „przez spóźniony TIR przewoźnika”).
  - **Braki z winy magazynu:** 15 zł za karton „brak na półce” albo „nie zdążyli”. Brak w magazynie to sprawa dostawcy i klienta, więc jest bez kary.
  - Pomyłki w kompletacji: etap 11 (dziś symulacja ich nie robi).
- **Koszty:**
  - **Ludzie:** godzina obecności na zmianie (przerwa jest płatna). Własny pracownik 42 zł/h (pełny koszt pracodawcy), agencja 58 zł/h, dodatek za porę nocną (22–6) 6 zł/h.
  - **Leasing wózków za dobę:** reach truck 160 zł, wózek kompletacyjny 110 zł, paleciak 45 zł (liczba wózków na początku doby).
  - **Prąd za godzinę pracy wózka z zadaniem:** RT 4 zł, KP 3 zł, PT 1,5 zł.
  - **Folia i etykiety:** 6 zł na paletę wysyłkową.
  - Przeglądy i szkody: etap 11.
- **Saldo:** start 0 zł („przejmujesz magazyn”) plus wyniki wszystkich dni. Na razie bez konsekwencji pod kreską – te przyjdą z rozgrywką (etap 10).
- **Strojenie (30.11, próba 3 dni, seedy 3 i 5, automat, pełna obsada startowa):** koszty dnia roboczego ok. 27 tys. zł (ludzie ok. 20 tys.), przychód ok. 29–31 tys. zł, wynik ok. +2–4 tys. zł. Niedziela (bez wyjazdów, ludzie na zmianach) wychodzi na minus ok. 10 tys. zł – to dźwignia dla gracza (obsada w niedzielę). Pierwsze stawki (składowanie 1 zł) dawały +20 tys. zł dziennie: 22,7 tys. palet na stanie to za dużo przychodu za nic.
- **Raport (zakładka „Wyniki”, saldo przy zegarze):** ostatnie 7 dni z wynikiem i OTIF, a dla wybranego dnia wskaźniki i rachunek: przychód, kary, koszty, wynik. Bieżący dzień liczy się do tej chwili, przy czym składowanie i leasing są naliczone za całą dobę od jej początku.

### Wskaźniki (KPI)

| Wskaźnik | Co mierzy | Stan |
| --- | --- | --- |
| Terminowość wysyłek | Odsetek tras, które odjechały w terminie (spóźnienie przewoźnika się nie liczy) | etap 9 |
| OTIF | Odsetek tras na czas i bez braków z winy magazynu | etap 9 |
| Kompletność | Kartony, które pojechały, z zamówionych (bez braków w magazynie) | etap 9 |
| Wydajność kompletacji | Kartony, które pojechały, na godzinę ludzi na wózkach kompletacyjnych | etap 9 |
| Koszt na paletę | Koszty doby podzielone przez palety przyjęte i wydane | etap 9 |
| Dokładność kompletacji | Odsetek linii zamówień bez błędu | etap 11 (pomyłki) |
| Czas rozładunku | Średni czas od przyjazdu TIR-a do zwolnienia doku | później |
| Zapełnienie | Odsetek zajętych miejsc paletowych | jest w zakładce Lokacja |

## Wizja rozgrywki: gracz jako kierownik (zapisane 30.11 z rozmowy z użytkownikiem)

**Teraz:** budujemy wszystko jako automat („świat idealny”), żeby widzieć, czy symulacja działa i gdzie pojawiają się problemy. Problemy wyszłyby też przy ręcznym graniu, ale automat pokazuje cały świat naraz. Rozgrywkę opisaną niżej robimy później. Wtedy przy każdym procesie automat da się wyłączyć, a gracz przejmuje jego rolę.

**Obawa użytkownika:** gdy wszystko dzieje się samo, gracz nie ma co robić. Gra ma być grą, w której człowiek się poci, a nie dużą symulacją z planowaniem. Odpowiedzią jest koncepcja poniżej.

**Gracz jest kierownikiem, nie operatorem wózka.** Nie klika pojedynczych palet ani gniazd. **Przydziela ludziom robotę, a WMS prowadzi ich po szczegółach** (jak w realu: terminal na wózku podaje kolejne zadanie). WMS podpowiada, ale nie decyduje, kto, co i kiedy robi. „Ogłupiamy” go tylko w tym zakresie.

**Przykłady z rozmowy:**
- **Plac:** TIR wjeżdża tylko na parking. Gracz dostaje informację, że TIR przyjechał, może zobaczyć szczegóły (co to za TIR, czy jest przed czasem) i sam podstawia go pod dok.
- **Rozładunek:** dok miga „do rozładunku”. Gracz wybiera paleciak i mówi mu ogólnie „rozładuj TIR-a na PZ-01”. Paleciak jeździ, skanuje palety i odstawia je do bufora, jak dziś.
- **Rozlokowanie:** gracz przydziela reach trucka do rozlokowania towaru z PZ-01 („ty rozlokuj ten towar”), a WMS wskazuje, gdzie każda paleta ma jechać, jak dziś. Opcja dla gracza: „nie sugeruj się WMS-em” i ręczne wskazanie gniazd i pozycji dla palet.
- **Uzupełnianie:** potrzebne uzupełnienia wyskakują z priorytetem. Pilne (kompletator czeka) idzie na początek kolejki, a na zapas („udało się skompletować, ale na przyszłość”) może poczekać. Gracz wybiera, kto teraz uzupełnia. Jak nie ma wolnego wózka, musi komuś przerwać zadanie i przydzielić mu nowe.
- **Kompletacja:** dla trasy gracz wybiera, ilu kompletujących ma zacząć przy niej jeździć teraz. Dobrania i dokompletowania od razu migają i czekają na przydział.
- **Pojedyncze palety** gracz rusza tylko w wyjątkach (np. uzupełnienie ręczne).
- **Czas:** przyspieszanie występuje rzadziej i na krótko, bo co chwilę trzeba podjąć decyzję. Każda robota się kiedyś kończy, człowiek staje wolny i trzeba mu dać następną.

**Fale do przemyślenia.** Obecne fale są zrobione pod pełny automat. Ręcznie byłoby tak: przeklikać falę, przyspieszyć czas i zrobiłoby się samo. Kierunek:
- zamówienia wpadają w ciągu dnia co jakiś czas, partiami, a nie raz;
- gracz puszcza trasy i decyduje, ilu ludzi przy nich pracuje;
- **kontrakt ma limity przepustowości**: ile wolno przywieźć i wywieźć, żeby magazyn nie był zalany.

**Start gry:**
- **Na początek** jak dziś: pełny albo ok. 50% zapełniony magazyn z obecnym kontraktem. Do ugryzienia jest to, że od razu zarabiamy. Propozycja: „przejmujesz działający magazyn jako nowy kierownik”, może z bałaganem po poprzedniku (braki ludzi, zaległości).
- **Kiedyś** start od zera: pusty, nowo powstały magazyn. Podpisujemy kontrakty, zatrudniamy ludzi albo bierzemy ich z agencji (na start 0 pracowników). Po kontrakcie przyjeżdżają masowe dostawy (zatowarowanie), a pierwszy wyjazd jest dopiero następnego dnia albo po kilku dniach.
- **Mniejszy magazyn i mniejsze sieci sklepów** jako start albo kolejne mapy. Na tej mapie od razu duże kontrakty.

**Nadmiar palet ponad naczepę (rozmowa 30.11):** transport jest po stronie sieci (przewoźnicy klienta), a planista transportu siedzi u klienta i planuje trasy na podstawie szacunku palet. Magazyn odpowiada za zbudowanie palet tak, żeby się zmieściły. Zasada kosztów: płaci ten, kto zawinił. Zamówienie ponad limit z kontraktu to koszt klienta, a źle zbudowane palety albo nasz błąd w planie to koszt magazynu (np. obciążenie za dodatkowe auto).
- **Automat (teraz):** nadmiar ma się zdarzać rzadko. Gdy się zdarzy, łączy niepełne palety tego samego sklepu na polu, a jeśli dalej się nie mieści, trasa jedzie z pełną naczepą, a reszta zostaje.
- **Docelowa gra:** decyzja gracza – łączyć palety (czas, ryzyko spóźnienia), zamówić dosyłkę (koszt, gdy to wina magazynu) albo zostawić towar (kara od klienta).

**Moje propozycje do omówienia** (użytkownik ich jeszcze nie przyjął ani nie odrzucił):
- przy dużej skali automat jako płatny pracownik (brygadzista strefy) albo moduł WMS, który przejmuje jedną kolejkę;
- presja z kosztów i kar (etap 9) oraz ze zdarzeń: nieobecności, awarie, uszkodzony towar, pilne zamówienia (etap 11, realizm).

## Etap 10a: plac, doki, kontrola i dokumenty w rękach gracza (zasady ustalone 30.11)

Pierwszy proces przejmowany przez gracza. Obejmuje **oba rodzaje TIR-ów** (dostawy i trasy), bo wszystkie przechodzą przez tę samą portiernię i dopiero tam wiadomo, kto przyjechał i po co. Automat każdej z tych ról zostaje w kodzie do prób i debugowania, ale w UI gracza jest schowany.

1. **Portiernia:** każdy TIR staje przy szlabanie, rejestracja trwa ok. 2 min, jeden TIR naraz. Po rejestracji gracz widzi, kto przyjechał (dostawa: dostawca i palety; trasa: sklepy, cut-off), oraz czy jest przed czasem, na czas, czy spóźniony względem awizacji. Z wyglądu TIR-a nie da się tego poznać: naczepa poza dokiem jest zamknięta (bez palet i paska ładunku), a wnętrze widać dopiero pod rampą. Nad TIR-em jest tablica rejestracyjna (`sim/plates.ts`, stała dla seeda i TIR-a), a nie numer awizacji lub trasy; na listach w zakładkach tablica stoi obok numeru, żeby dało się dopasować TIR-a z planu. Gracz decyduje: **pod wskazany dok**, **na parking** albo **na parking zewnętrzny**. Dopóki nie zdecyduje, TIR stoi przy szlabanie, a kolejni czekają za nim na pasie wjazdowym i na drodze.
2. **Przełączniki portiera:** „wpuszczaj wszystkich na parking” (gdy parking pełny, odsyła na zewnętrzny) oraz „nikogo nie wpuszczaj” (rejestruje i odsyła na parking zewnętrzny). Bez przełącznika portier czeka na decyzję gracza.
3. **Parking i parking zewnętrzny:** z obu gracz wzywa TIR-y sam („Podstaw pod dok” z parkingu, „Wezwij na plac” z zewnątrz; dojazd 10–15 min jak dziś). Pole do błędu: wpuszczenie kogoś dużo za wcześnie zabiera miejsce punktualnym. Próba z zapchanymi dokami – później.
4. **Doki tylko pasujące:** dostawę da się podstawić wyłącznie pod dok przyjęć (PZ), trasę pod dok wysyłek (WZ).
5. **Paleciaki:** dok miga „do rozładunku” albo „do załadunku”. Gracz wybiera paleciak i daje mu „rozładuj” albo „załaduj”; szczegóły (kolejność palet, bufor, pole) prowadzi WMS jak dziś. Paleciak po skończonej robocie staje wolny, a gra daje znać.
6. **Kontrola przyjęcia:** gracz zleca kontrolę konkretnemu człowiekowi (np. operatorowi paleciaka po rozładunku albo komuś wolnemu). Sprawdza paletę po palecie (ok. 45 s), może zacząć już w trakcie rozładunku. Reach truck rozlokowuje tylko palety sprawdzone. Bez kontroli bufor się zapycha i następny TIR nie ma gdzie się rozładować.
7. **Jedno biuro dokumentów na PZ i WZ:** po kontroli gracz klika „przygotuj dokumenty PZ”, po załadunku „przygotuj dokumenty WZ” i od razu wybiera miejsce w kolejce: **od razu** (przerywa bieżące), **następne** albo **na koniec**. Jedna osoba, jedna kolejka – gracz wybiera, czy najpierw wypuścić dostawę, czy trasę. Prognoza pokazuje, czy trasie grozi spóźnienie. Czasy: PZ 10 min, WZ 8 min + 3 min na sklep (jak dziś).
8. **Kara za przestój:** TIR z awizacją, który czeka z winy magazynu, nalicza karę. Licznik startuje od późniejszej z godzin: awizacja albo przyjazd (kto przyjechał za wcześnie, czeka na własny koszt). 2 h bez kary, potem ok. 150 zł za każdą rozpoczętą godzinę – stawka do dostrojenia na próbie.

**Kolejność budowy** (krótkie kroki, każdy do sprawdzenia w grze): 1) portiernia i parkingi ✅ (30.11: `world.gateMode`, `gateSend` w `systems/yard.ts`, zakładka „Plac”; gra startuje z portierem „ręcznie”, a brak trybu = schowany automat, na którym jadą testy i próby; automat widać w zakładce tylko z `?debug` w adresie), 2) podstawianie pod doki, 3) przydział paleciaków, 4) kontrola, 5) biuro dokumentów, 6) kary za przestój – kroki 2–6 zrobione 30.11 naraz (na prośbę użytkownika), do wspólnego testowania.

**Jak zbudowane (30.11):**
- Flagi: `world.dispatchMode = 'manual'` (doki, także tras), `world.manual = { palletTrucks, check, paperwork }`. Gra startuje ze wszystkimi ręcznie (`worker.ts`, init); brak flag = schowany automat (testy, próby). Z `?debug` w zakładce „Plac” są przełączniki automatu.
- **Doki tras:** WMS dalej daje puszczonej trasie dok (pole odkładcze), bo bez niego nie ruszy kompletacja. TIR-a pod ten dok podstawia gracz (z bramy albo z parkingu, `sendRouteTruck`). TIR trasy jeszcze niepuszczonej gracz może postawić pod dowolny wolny dok WZ.
- **Kontrola** robi operator paleciaka wskazanego przez gracza (`Equipment.checkingAppointmentId`). Paleciak stoi i nie bierze zadań; tempo zależy od człowieka. Każdy kontrolujący sprawdza swoją paletę (`checkPalletId`), więc dwóch to dwa razy szybciej (uwaga użytkownika 30.11). Kontrola przez osobę bez wózka – później.
- **Uwagi z testów 30.11:** portier na starcie „wszyscy na parking”. Na kartach TIR-a są godziny: awizacja, przyjazd, pod dokiem, rozładowany i sprawdzony albo załadowany, cut-off, „przestój od”. Przyciski dokumentów pokazują godzinę gotowości, a na czerwono te po terminie. Klik w TIR-a na mapie otwiera „Plac” i przewija do jego karty, a link „→ Przyjęcia/Wysyłki” przewija do pozycji w tamtej zakładce.
- **Polecenie gracza omija role paleciaka** z karty floty (dopisuje rolę), jak ręczne „Przenieś paletę”.
- **Biuro:** jedna kolejka `paperworkQueue` na trasy (WZ) i awizacje (PZ). PZ 10 min. Po załadunku trasa ma `loadDone` i czeka na zlecenie.
- **Przestój:** `bookDemurrage` przy odjeździe (dostawa i trasa), liczony też w automacie. W „Wynikach” jest osobna linia kar.
- **Biuro (1.12, na prośbę użytkownika):** zakładka „Biuro” i to samo okienko po kliknięciu „Biura i socjalu” na planie. Kolejka dokumentów PZ/WZ w kolejności pracy: pozycja, PZ/WZ, tablica, czyje (klik → „Plac”), „robi teraz” (pierwsze tyle, ile osób w biurze), ile zostało, godzina gotowości i termin (cut-off trasy bez kary albo „przestój od”); na czerwono, gdy nie zdąży. Gracz przestawia kolejkę strzałkami: ⤒ na samą górę (przerywa ostatnie z robionych – zachowują pozostały czas), ↑, ↓ (`movePaperwork` w `systems/paperwork.ts`). Pod spodem „Czekają na zlecenie” – załadowane trasy i sprawdzone dostawy bez dokumentów, z przyciskami od razu / następne / na koniec.
- **Zakładka „Plac” → „Doki”:** zajęte doki z tym, co się dzieje. Co czeka na gracza (rozładunek, kontrola, załadunek, dokumenty), miga. Na przyciskach paleciaków widać, czy są wolne. Przy dokumentach dymek pokazuje, kiedy będą gotowe.

**Zmiany 2.12 (obserwacje użytkownika z gry):**
- **Jeden paleciak na TIR-a** (rozładunek i załadunek). Drugi stałby przed dokiem, aż pierwszy skończy całą naczepę, i blokował drogę. Gra odmawia z nazwą przydzielonego („…rozładowuje już PT-01 (na przerwie). Odwołaj go (✕)…”). Paleciak sam nie przerywa, a po przerwie wraca do swojego TIR-a. `startUnload`/`startLoad` sprawdzają, `stopUnload`/`stopLoad` odwołują: dowiezie bieżącą paletę i schodzi z TIR-a.
- **Przyciski paleciaków w „Placu” i okienku doku:** przydzielony do tego TIR-a jest podświetlony z ✕ (także na przerwie: `· przerwa`), a ponowny klik go odwołuje. Zajęty gdzie indziej jest **pomarańczowy** z dopiskiem, co i gdzie robi (`· załadunek TR-…, dok …`), żeby od razu było widać, skąd go zabierasz. Wolny jest zielony.
- **Rozładunek z kontrolą jednym paleciakiem:** w wierszu „Kontroluj:” przycisk paleciaka, który rozładowuje ten TIR, przełącza się klikiem: **po rozładunku** (rozładowuje całą naczepę, zostaje przy ostatniej palecie i sprawdza wszystkie) → **na bieżąco** (odstawia paletę, sprawdza ją przy niej, potem jedzie po następną) → bez kontroli. Kontrolujący stoi przy palecie i trzyma odcinek pod sobą, nie wraca na postój; wraca po sprawdzeniu całej dostawy (`Equipment.checkMode`, `unloadsAndChecks`, `unloaderMayUnload`). Inne paleciaki można dać do kontroli jak dotąd. Odwołanie z rozładunku zdejmuje też kontrolę.
- **Koszt „na bieżąco” (próba 3 h, 4 seedy):** pas bufora jest jednotorowy, a kontrolujący stoi przy jego wylocie. RT jadący po paletę z tego pasa czeka na alei głównej (3–8 razy po ponad 3 min na 3 h; przy „po rozładunku” prawie wcale). Nie wjeżdża w pas, więc nie zamyka paleciaka. Zostawione świadomie jako wybór gracza: szybciej sprawdzone palety albo płynniejsze rozlokowanie. *Blokada RT przy starcie zadania nic nie dała (czekają RT, które ruszyły wcześniej) – wycofana.*

## Etap 10b: rozlokowanie w rękach gracza (zasady ustalone 30.11)

Drugi proces przejmowany przez gracza. Propozycje spisał Claude, użytkownik przyjął je bez zmian. Automat rozlokowania zostaje w kodzie (flaga `world.manual.putaway`, przełącznik z `?debug`).

1. **Przydział do dostawy:** gracz wybiera reach truck przy dostawie („Rozlokuj: RT-03”). Jedną dostawę może rozlokowywać kilka wózków naraz. Wózek ma naraz jedną dostawę; nowe polecenie zabiera go z poprzedniej.
2. **Przydział trwa do ostatniej palety dostawy.** Wózek bierze tylko sprawdzone palety, najstarsze pierwsze. Gdy nie ma sprawdzonej palety, a kontrola trwa, czeka na swoim stanowisku („czeka na kontrolę”) – nie przy doku, bo zablokowałby pas przyjęć.
3. **Koniec:** po ostatniej palecie wózek staje wolny, a gra daje znać (jak przy paleciaku).
4. **Odwołanie:** gracz może zabrać wózek w każdej chwili („Odwołaj”); paletę, którą wiezie, wózek odkłada.
5. **Czekanie widać:** wózek przydzielony do dostawy, który stoi bez palety, ma status „czeka na kontrolę” albo „czeka na wolną aleję B-07 (limit 2 RT w alei)” – ten drugi, gdy palety mają miejsca (np. wskazane ręcznie) w alejach, gdzie już pracują dwa reach trucki.
5a. **Miganie:** dostawa miga „do rozlokowania”, gdy ma sprawdzone palety w buforze i żadnego reach trucka. Licznik: w buforze, sprawdzone, rozlokowane z ilu. Dostawa zostaje na liście doków także po odjeździe TIR-a, dopóki ma palety w buforze.
6. **„Nie sugeruj się WMS-em” dla jednej palety:** w buforze widać propozycję WMS z oceną i to, czy dostawa ma reach truck. „Wskaż inne miejsce” pozwala kliknąć gniazdo i lokację w rezerwie (tryb jak „Przenieś paletę”). Na planie gniazdo kompletacyjne towaru ma fioletową obwódkę, a propozycja WMS niebieską; w siatce gniazda pasek pod lokacją pokazuje ocenę. Zmiana działa, dopóki wózek nie wziął palety; gra potwierdza ją komunikatem.
   - *Wybór alei dla całej dostawy był w pierwszej wersji – usunięty po teście 30.11 (użytkownik: bez sensu; kto chce inaczej, przeklikuje palety).*
7. **Twarde zasady pilnuje zawsze gra:** wysokość, waga, wolne miejsce, chemia i aerozole tylko w C. Inna strefa niż lokacja kompletacyjna jest dozwolona, z ostrzeżeniem.
8. **Ocena miejsca:** „blisko kompletacji” (aleja kompletacji), „sąsiednia aleja” (do 2 alej dalej, ta sama strefa), „daleko” (reszta). Konsekwencja przychodzi sama: dłuższe uzupełnianie.
9. **Przydział gracza jest nienaruszalny:** wózek przydzielony do dostawy nie bierze uzupełnień automatu (tylko ręczne przeniesienia wskazane jemu). Uzupełnianie jest na razie automatyczne i bierze tylko reach trucki bez przydziału.
10. **Brak miejsca w rezerwie:** paleta zostaje w buforze, dostawa pokazuje na czerwono „brak miejsca: N”.
11. **Bez nowych kar:** presję daje zapchany bufor → TIR czeka → przestój.

**Na później:**
- kolejka przydziałów jednego wózka („po PZ-01 jedź na PZ-03”), gdy okaże się potrzebna;
- **pomysł użytkownika (30.11): biedny WMS na start, rozbudowa za pieniądze.** Na początku WMS podpowiada mało (gracz sam rozlokowuje), a za pieniądze można go rozbudować, żeby sam przydzielał. Nie teraz.

**Jak zbudowane (30.11):** `Equipment.putawayAppointmentId`, `Task.putawayOf` (dostawa palety), `Task.manualTarget` (miejsce wskazane przez gracza), komendy `startPutaway`, `stopPutaway`, `retargetPutaway` (`systems/putawayManual.ts`); ocena `putawayRating` w `wms/putaway.ts`.

## Etap 10c: uzupełnianie w rękach gracza (zasady ustalone 30.11)

Trzeci proces przejmowany przez gracza. Propozycje spisał Claude, użytkownik je przyjął i dopowiedział strefy i sortowanie. Automat zostaje w kodzie (flaga `world.manual.replenish`, przełącznik z `?debug`). WMS dalej sam wykrywa, co trzeba uzupełnić (progi min/max, fale, dobrania) – gracz decyduje, kto to wozi.

1. **Rola „uzupełniaj”:** gracz mówi reach truckowi „uzupełniaj” (jak „rozlokuj” przy dostawie). Wózek bierze kolejne pozycje z kolejki, aż gracz zmieni mu robotę. Wózek ma naraz jedną robotę: rozlokowanie dostawy albo uzupełnianie; nowa zabiera starą (bieżącą paletę dokończy). Wózek bez roboty stoi na stanowisku.
   - **Pożyczony na rozlokowanie wraca (1.12, na prośbę użytkownika):** wózek wzięty z uzupełniania do dostawy zapamiętuje swoje strefy (`Equipment.replenishZonesSaved`) i po ostatniej palecie wraca do nich sam (komunikat). „Odwołaj” w trakcie rozlokowania też odsyła go do stref; drugie „Odwołaj” – na postój. W zakładce „Wózki RT”: „rozlokowanie AW-… · potem wraca do: A, B”, zapamiętane strefy w przerywanej ramce.
2. **Strefy do wyboru, kilka naraz:** gracz zaznacza strefy wózka (A, B, C – dowolny zestaw, np. A i B). Wózek bierze tylko pozycje ze swoich stref (paleta w rezerwie tej strefy), w kolejności WMS; wszystkie trzy = cała hala, odznaczenie ostatniej = wózek przestaje uzupełniać. *(Pierwotnie: jedna strefa albo „cała hala” – zmiana na prośbę użytkownika 1.12.)*
3. **Kolejka sortuje się sama (WMS):**
   - **pilne** (czerwone, miga): towar czeka na dobranie (kompletator zastał pustą półkę) – według cut-off trasy, która czeka;
   - **pełna paleta na pole** (niebieskie): cała paleta z rezerwy prosto na pole trasy, bez kompletacji – według cut-off trasy (osobna kategoria przed „pod kompletację” na prośbę użytkownika 30.11);
   - **pod kompletację** (żółte; pierwotnie „na falę”): puszczona fala zaplanowała kompletacje, które zabiorą towar z półki – według cut-off najwcześniejszej trasy, która go zabierze;
   - **na zapas** (szare): stan spadł do min – najbardziej pusta półka pierwsza.
   Pozycja może z czasem zmienić kolor (np. z „na zapas” w pilne) – kolejka liczy się na bieżąco.
4. **Ręczne zmiany gracza są ważniejsze od sortowania:** „Na początek” (na samą górę), „Zrób teraz: RT-xx” (wskazany wózek bierze tę pozycję jako następną, nawet bez roli), „Wstrzymaj” / „Wznów”.
5. **Limit 2 reach trucków w alei** obowiązuje: gdy aleja pierwszej pozycji jest pełna, wózek bierze następną.
6. **Przerwanie:** zmiana roboty albo „Zrób teraz” działa po bieżącym zadaniu – wózek najpierw dowozi paletę, po którą jedzie albo którą wiezie. *(Odstępstwo od propozycji: przerwanie jazdy po paletę w pół drogi ruszałoby planowanie ruchu – na później, jeśli okaże się potrzebne.)*
7. **Miganie i komunikat:** pilne uzupełnienie, którego nikt nie weźmie (żaden wózek z rolą nie obsługuje jego strefy) – pozycja miga z dopiskiem „nikt nie uzupełnia strefy B”, gra daje znać. Na liście najpierw „Czeka na wózek” w kolejności WMS, pod spodem „W drodze” (uwaga z testu 30.11: jadące na górze zasłaniały pilne).
8. **Zakładka „Wózki RT”** (pierwotnie „Reach trucki”, skrócona, żeby zakładki mieściły się w stałej siatce 5 × 2): wszystkie wózki z bieżącą robotą i przyciskami („Uzupełniaj strefy: A / B / C” – kilka naraz, „Odwołaj”), pod spodem kolejka uzupełnień (w drodze, potem czekające).
9. **Bez nowych kar:** brak uzupełnienia → dobranie → spóźniona trasa albo karton, który nie pojechał (kary już są).

**Zmiana 4.12: aleje i rodzaj pracy zamiast stref, zakładka „Wózki RT” w tablecie.** Użytkownik: uzupełnienia ściśle wiążą się z kompletacją, ale osobna zakładka, żeby nie zaśmiecać jednego widoku.
- RT ma **rodzaj pracy** (`replenishWork`: uzupełnianie, pełne palety – każde osobno) i **aleje** (`replenishAisles`). Bez alej = cała hala. Wyłączenie obu rodzajów pracy zostawia aleje; oba puste i bez alej = „Odwołaj”.
- Pozycja kolejki należy do alei (`ReplenishItem.aisle`): uzupełnienie – aleja półki (tam brakuje towaru kompletatorom), pełna paleta – aleja rezerwy.
- W trakcie rozlokowania zmiana roboty trafia do zapamiętanej (`replenishSaved`) i nie przerywa rozlokowania; rozlokowanie przydziela się dalej w „Dokach”, na karcie RT widać „rozlokowanie … ↗”.
- Zaznaczenie alej jest wspólne dla „Kompletacji” i „Wózków RT”. Limit RT alei ustawia się w „Wózkach RT”; w „Kompletacji” wiersz alei ma znacznik RT (ilu RT, „RT ✓” – cała hala, „⚠ RT” – pilne bez nikogo).
- Zakładka „Wózki RT” z bocznego paska usunięta.

**Jak zbudowane (30.11):** `Equipment.replenishing`, `Equipment.replenishZones` (od 4.12: `replenishWork`, `replenishAisles`, `replenishSaved`), `Task.held`, `Task.bumpedAt`; kolejka `wms/replenishQueue.ts` (liczona w workerze, w migawce `replenishQueue`); komendy `setReplenishing`, `replenishNow`, `bumpReplenish`, `holdReplenish` (`systems/replenishManual.ts`).

## Etap 10d: kompletacja i fale w rękach gracza (zasady ustalone 1.12)

Czwarty proces przejmowany przez gracza. Propozycje spisał Claude, użytkownik je przyjął; czwartą falę zaproponował użytkownik („zmiana I stoi do 12:00”). Automat zostaje w kodzie (flaga `world.manual.picking`, przełącznik z `?debug`).

**Kontrakt: czwarta fala „południowa”**
1. Zamówienia spływają o **6:00**, wyjazdy **14:00–16:00** – bliskie sklepy, dostawa po południu.
2. Udział w towarze dnia: poranna 45%, dzienna 20%, **południowa 15%**, wieczorna 20%. Tras dalej 28 (12 / 6 / 4 / 6).
3. Zmiana poranna kompletuje od 6:00 falę południową, a od 12:00 wieczorną. Obsadę startową stroimy po próbie.

**Fale**
4. Fale i trasy puszcza gracz (tryb ręczny „Puść falę / trasę / resztę” jest domyślny, automat pod `?debug`). Fala po spływie zamówień miga „do puszczenia”, gra daje znać.

**Kompletatorzy**
5. **Gracz przydziela KP do podstrefy** (A1…A4, B1…B3, C), jak RT do stref. Jedna podstrefa naraz *(od 2.12 kilka – niżej)*, najwyżej 3 KP *(od 3.12 – 4, przy flocie 26 KP)* w podstrefie. KP bez przydziału stoi na postoju. Automat przerzucający KP co 10 s w grze jest wyłączony. **Dlaczego podstrefa, a nie trasa:** paleta przechodzi przez podstrefy z rąk do rąk (pick and pass), a podstrefa pilnuje limitu wózków w alei; KP przypisany do trasy jeździłby po całej hali i wróciłyby zatory.
6. **Kolejka podstrefy (WMS):** najpierw pilne dobrania, potem części palet według cut-off trasy. Gracz może dać trasie **„Na początek”** – jej palety przeskakują kolejkę we wszystkich podstrefach. „Wstrzymaj” / „Wznów” zostają.
7. **Brak pracy:** KP, który skończył robotę w podstrefie, staje przy jej wejściu („brak pracy w A2”), gra daje znać, gracz go przerzuca. Przerzucenie działa po bieżącej części palety (jak 10c).
8. **Dobrania migają.** Bierze je pierwszy KP z podstrefy towaru; gdy nikogo tam nie ma – miga „nikt nie kompletuje w A1”.
9. **Zakładka „Wózki KP”** (dziesiąte miejsce siatki): na górze podstrefy – czekająca praca, ilu KP, „potrzeba N KP” (przeniesione na górę na prośbę użytkownika 1.12), pod spodem KP z podstrefą i przyciskami podstref, na dole dobrania. Okienko podstrefy na planie ma te same przyciski.
10. **Podpowiedzi zostają:** „skończą ok. …” i „potrzeba N KP” liczone z przydziału gracza.
11. Pełne palety na pole robią dalej reach trucki z kolejki uzupełnień (10c). Bez nowych kar.

**Kolejność budowy:** 1) fala południowa w kontrakcie, 2) flaga `manual.picking`: przydział KP do podstref bez automatu, postój i „brak pracy”, 3) „Na początek” dla trasy, 4) zakładka „Wózki KP” i przyciski w okienku podstrefy, 5) miganie fal i dobrań. Wszystkie kroki zrobione 1.12 naraz.

**KP w kilku podstrefach (2.12, decyzja użytkownika – wariant B):** przyciski podstref przełączają: klik dodaje podstrefę, ponowny ją zabiera (np. KP-01: B1+B2+B3, KP-02: tylko A1). Limit 3 KP na podstrefę liczy każdą podstrefę KP. Gdy paleta przechodzi przez kilka podstref tego samego KP, wiezie ją dalej bez odstawiania na P&D: przy starcie części palety dokleja kolejne części ze swoich podstref (`legsToAbsorb`, `absorbLegs`), a P&D rezerwuje dopiero przed pierwszą obcą podstrefą (albo jedzie od razu na pole). Oszczędza jazdę i miejsca na P&D. Prognoza liczy takiego KP po trochu w każdej podstrefie. Automat dalej daje jedną podstrefę (`Equipment.pickZones` puste, `pickZone` = pierwsza).

**Jak zbudowane (1.12):**
- `systems/pickManual.ts`: kolejka (`comparePickTasks`: `Route.pickBumpedAt`, potem `Task.topUp`, potem priorytet/cut-off), `updatePickZones` (bez flagi automat co 10 s; z flagą tylko pierwsza minuta gry – nocną zmianę zastajemy rozstawioną), `noticeIdlePickers`, komenda `bumpRoutePick`. `setPickZone` z flagą: null = „Odwołaj”, limit 3 liczy wszystkich KP z człowiekiem w podstrefie.
- **Start gry:** fale ze spływem przed startem (dzienna, niedziela 22:00) puszczają się same także w trybie ręcznym – poprzedni kierownik je puścił. Gra startuje z `waveMode = 'manual'` i `manual.picking`; przełącznik automatu fal w „Wysyłkach” tylko z `?debug`, przełącznik „podstrefy KP” w „Placu” (debug).
- **Prognoza** (`wms/pickForecast.ts`) z flagą liczy z faktycznego przydziału (podstrefa z pracą bez KP = trasa „nie skończy”), trasy „na początek” przed resztą; `subzones[id].suggested` – ilu KP dać przy najlepszym rozstawieniu „potrzeba N”.
- **Odstępstwo od pkt 7:** KP bez pracy zjeżdża na postój (jak dotąd), a nie staje przy wejściu do podstrefy – postój przy P&D zatykałby aleję poprzeczną. Status i komunikat „brak pracy w A2” są.
- **Przydział zostaje na wózku** przez zmianę: nowa zmiana przejmuje podstrefy wózków po poprzedniej.
- **Podstrefy w „Wózkach KP” (1.12, zamiast kolumny „praca”, którą użytkownik uznał za mało mówiącą):** karta na podstrefę – KP / przydałoby się, „teraz: N pal. · M kart.” (do wzięcia od razu), „dopłynie: N” (dalsze części z wcześniejszych podstref), „P&D x/4”, najpilniejsza trasa, a z prawej „skończą ok.” (zielone przed najpilniejszym cut-off, żółte po nim, czerwone po ostatnim), „stoi: P&D przed B2 pełne”, „nikt nie zbiera!” albo „nic nie ma”. Karta z pracą bez KP albo z pełnym P&D – czerwona. KP, który stoi przez pełne P&D, ma status „czeka: P&D przed B2 pełne”. Na P&D w siatce gniazda: „czeka na B2” / „bierze KP-05” zamiast „w zadaniu”.
- **Wydajność UI (1.12):** zakładka i plan przeglądały wszystkie lokacje hali co migawkę, żeby znaleźć P&D – gra cięła. Stanowiska P&D liczone raz na halę (`ui/handovers.ts`), trasy i zadania z map.
- **Miganie doków (1.12, zaległość z 10a):** dok miga na planie (białe pulsowanie i żółta ramka), gdy TIR czeka, aż gracz zleci dokumenty: dostawa sprawdzona bez PZ albo trasa załadowana bez WZ.
- **Zapchane P&D (1.12, prośba użytkownika):** gdy na stanowisku przed podstrefą stoją wszystkie 4 palety, a żaden KP nie jedzie po paletę z niego, gniazdo P&D ma na planie grubą czerwoną obwódkę (liczone w `ui/HallView.tsx`, rysowane razem z obwódkami pustych półek).
- **„Przydałoby się” i „potrzeba N KP”** z flagą: każda podstrefa z pracą co najmniej 1 KP (bez automatu pusta podstrefa zatyka P&D i staje cała strefa), a „potrzeba” nie mniej niż podstref z pracą. Wcześniej podpowiedź dawała 0 podstrefom z dużą pracą, bo liczyła, jakby automat przerzucał ludzi.
- **Podstrefa dołożona w trakcie palety (2.12):** KP sprawdza ponownie po swojej części, aż do odstawienia palety. Gdy następna część jest teraz w jego podstrefach, zwalnia zarezerwowane P&D i dokleja ją (`rejoinLegs`). Zdjęta podstrefa: to, co już doklejone, kończy.
- **Zaczęte palety przed nowymi (2.12):** kolejka KP: „na początek”, dobrania, cut-off, potem część z P&D przed nową paletą, a między P&D – dłużej czekająca (`comparePickTasks`). Wcześniej przy tej samej trasie wygrywała nowa paleta (starsze zadanie), a P&D się zapychały.

### Tablet kierownika i aplikacja „Kompletacja” (4.12, pomysł użytkownika)

- **Tablet:** przycisk „📱 Tablet” przy zegarze albo klawisz `T`. Wjeżdża od dołu na pierwszy plan (ok. 0,3 s), mapa pod nim ciemnieje. Zamyka się przez `Esc`, klik obok albo przycisk home. **Otwarcie zawsze zwalnia czas do x1** (decyzje spokojnie). W środku pasek aplikacji – tu stopniowo przenosimy rzeczy z bocznego paska (za ciasno). Treść liczy się tylko przy otwartym tablecie. Pliki: `ui/Tablet.tsx`, `store/tabletStore.ts`.
- **Aplikacja „Kompletacja”** (`ui/PickingApp.tsx`), dwie kolumny przewijane osobno:
  - **Aleje** pod grupami (dawne podstrefy): palety, przystanki, czas (z mierzonym tempem grupy), P&D, kto przypisany, limit KP i RT. Aleja z pracą bez nikogo – czerwona „nikt nie przypisany”; nad kolumnami „Bez nikogo: N alej (…)”. Zaznaczanie: klik, Shift+klik – zakres w widocznej kolejności, nagłówek – cała grupa.
  - **Kompletatorzy:** wprawa na KP, suma pracy (praca alej dzielona między przypisanych), aleje, co robi. Przyciski: **Przypisz** (zaznaczone aleje; pełne pomija; po przypisaniu zaznaczenie się czyści), **Zabierz** (zaznaczone, inne zostają), **Zaznacz przypisane**, **Odwołaj**, 📍 (kamera za wózkiem).
  - **Sortowanie** alej (kolejność / czas / palety / przystanki – w grupach, grupy według sumy) i KP (numer / wprawa / praca). Drugi klik odwraca kierunek (▼/▲). Kolejność zamrożona przy kliknięciu, żeby nic nie skakało.
- **Mapa → tablet (4.12):** klik w aleję otwiera „Kompletację” z tą aleją zaznaczoną (klik w podpis grupy – cała grupa), aleja pod kursorem ma żółtą obwódkę. Przełącznik **„Statusy alej”** koloruje całe aleje: czerwona – jest praca, nikt nie przypisany; zielona – ktoś przypisany (kolory urozmaicimy, gdy dojdą uzupełnienia RT). Klik w dok otwiera „Doki”, przewija do doku i raz nim mruga. Okienko doku na planie usunięte.
- **Aplikacja „Doki”:** kolumny PZ i WZ, każdy dok ma stałe miejsce z nagłówkiem (stan, przy PZ: wolne miejsca w buforze i kolejka serii, „Zamknij / Otwórz dok”), pod nim karta TIR-a jak w „Placu”, a pod dokiem PZ „Pokaż bufor” – rozwijana lista palet bufora (`ui/DockBuffer.tsx`). „Podstaw tutaj” wróci z Placem w tablecie (tam wybór, gdzie podstawić, z odnośnikiem do doku).
- **Limity alej (`World.aisleLimits`, `setAisleLimits`):** limit KP 0–5 (domyślnie 3) – ilu KP może mieć aleję przypisaną; nie da się zejść poniżej liczby przypisanych (aleja pominięta z komunikatem). Limit RT 0–2 (domyślnie 1) – ile reach trucków naraz z uzupełnianiem i pełną paletą. **Wszystkich wózków z pracą w alei naraz: limit KP + limit RT** (decyzja użytkownika; wcześniej stałe 3) – za dużo to korek na ryzyko gracza. Ustawiane przy alei albo hurtem dla zaznaczonych. Rozlokowanie dalej bez limitu, przeniesienie RT – 2. Próba 3 h na 4 seedach: bez zatorów, przepustowość jak wcześniej.

## Plan budowy etapami

Buduj od jednej palety jadącej przez magazyn do pełnej doby pracy. Każdy etap kończy się czymś, co widać na ekranie.

- [x] 1. **Szkielet:** Vite + React + TS, Web Worker z pętlą kroków, zegar gry z pauzą i przyspieszeniem.
  - Gotowe, gdy: na ekranie leci czas gry, a pauza i x10 działają.
- [x] 2. **Hala i lokacje:** generator układu (regały, aleje, doki, strefy), render w PixiJS, zoom i podgląd lokacji po kliknięciu.
  - Gotowe, gdy: widzisz całą halę i klikasz w `B-07-023-2-1`.
- [x] 3. **SKU i palety:** katalog ok. 3 000 SKU, stan początkowy magazynu, podgląd zawartości lokacji.
- [x] 4. **Ruch:** graf alei, A*, jeden wózek wykonujący zadanie „przewieź paletę z A do B” z realnym czasem jazdy i podnoszenia.
- [x] 5. **Przyjęcie i rozlokowanie:** awizacje, TIR na doku, rozładunek, kontrola, putaway według reguł.
  - Gotowe, gdy: TIR przyjeżdża, a jego palety lądują w rezerwie.
  - 5c-1 (zrobione): plac, TIR-y w ruchu, doki otwarte i zamknięte, dyspozytor placu (automat i ręcznie).
  - 5c-2 (zrobione): paleciaki przypisane do TIR-ów, „Rozładuj teraz”, „Wstrzymaj” i „Wznów”, wyłączne role reach trucków.
- [x] 6. **Kompletacja i uzupełnianie:** zamówienia sklepów, trasy, fale, picking, progi min/max.
  - 6a: zamówienia, trasy, fale, pola odkładcze. 6b: wózki kompletacyjne. 6c: uzupełnianie min/max.
- [x] 7. **Wysyłka:** pola odkładcze, owijanie, załadunek, cut-off.
  - Gotowe, gdy: przechodzi pełny przepływ od TIR-a z towarem do trasy do sklepu.
- [x] 8. **Ludzie i zmiany:** grafik, uprawnienia, wydajność, agencja, przerwy.
- [x] 9. **Ekonomia i KPI:** kontrakt, koszty, kary, raport dobowy (zakładka „Wyniki”, saldo przy zegarze).
- [ ] 10. **Rozgrywka – gracz jako kierownik** (sekcja „Wizja rozgrywki”): przy każdym procesie automat da się wyłączyć, a gracz przydziela ludziom robotę (rozładunek, rozlokowanie, uzupełnianie, kompletacja trasy), WMS prowadzi po szczegółach. Fale przerobione pod grę: zamówienia spływają w ciągu dnia, gracz puszcza trasy, kontrakt ma limity przepustowości.
  - 10a (w budowie): plac, doki, paleciaki, kontrola i dokumenty (sekcja „Etap 10a”).
- [ ] 11. **Realizm:** awarie, akumulatory, choroby i nieobecności, uszkodzenia, FEFO, inwentaryzacja, sezonowość, zwroty.
- [ ] 12. **Narzędzia gracza:** konfigurator reguł WMS, edytor układu hali, zapis i wczytanie gry.

Kolejność 9 → 10 → 11 ustalona 30.11: najpierw ekonomia (bez pieniędzy decyzje nie mają ceny), potem rozgrywka, a realizm dokładany już do grywalnej rozgrywki.

Po etapie 7 masz grywalny rdzeń. Wszystko dalej to warstwy realizmu, które możesz dokładać w dowolnej kolejności.
