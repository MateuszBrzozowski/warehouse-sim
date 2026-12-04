# Warehouse sim

Symulator dużego centrum dystrybucyjnego w przeglądarce. Grasz kierownikiem zmiany. Nie wozisz palet sam: przydzielasz ludzi do wózków, puszczasz fale zamówień, wpuszczasz ciężarówki pod doki i pilnujesz, żeby trasy do sklepów wyjechały na czas.

![Hala magazynu w trakcie zmiany](docs/img/hala.png)

> **Status: prototyp w rozwoju.** Symulacja działa od przyjęcia towaru do wysyłki. Gra startuje na pełnym ruchu: ok. 2000 palet na dobę na przyjęciu i tyle samo na wysyłce.

## Jak działa magazyn w grze

Towar przechodzi przez te same etapy co w prawdziwym magazynie:

```
Przyjęcie → Kontrola → Rozlokowanie → Rezerwa (wysokie regały)
                                            ↓
Wysyłka ← Pole odkładcze ← Kompletacja ← Uzupełnianie
```

- **Przyjęcie.** Ciężarówki od producentów przyjeżdżają na plac według awizacji, czyli zarezerwowanych okien czasowych. Każda awizacja ma swój dok z serii (kolejne awizacje dnia po kolei na kolejne doki), ale decydujesz, kogo wpuścić pod który dok. Paleciak rozładowuje palety na bufor przyjęć, kontroler sprawdza je z dokumentem, a biuro wystawia PZ.
- **Rozlokowanie.** Wózki wysokiego składowania (reach trucki, RT) odwożą pełne palety do rezerwy na wyższych poziomach regałów. Każda paleta musi zmieścić się w lokacji wysokością i wagą.
- **Uzupełnianie.** Gdy na najniższym poziomie, z którego się kompletuje, kończy się towar, reach truck zdejmuje paletę z rezerwy.
- **Kompletacja.** Kompletatorzy na wózkach kompletacyjnych (KP) zbierają kartony na mieszane palety dla sklepów. Każdemu przydzielasz aleje, w których pracuje. Jedną aleję może mieć domyślnie najwyżej 3 kompletatorów, a limit da się zmienić od 0 do 5. Paleta przechodzi przez aleje po kolei: kompletator robi od razu wszystkie części ze swoich alej, a przed cudzą aleją zostawia paletę na stanowisku przekazania (P&D) przy jej wjeździe. Szybko schodzący towar sklepy zamawiają też pełnymi paletami: reach truck wiezie je z rezerwy prosto na pole.
- **Wysyłka.** Gotowe palety czekają na polach przy dokach wysyłkowych albo w buforze wysyłkowym obok. Paleciak ładuje je na naczepę, biuro drukuje dokumenty WZ i trasa wyjeżdża.

Każda czynność zajmuje czas: jazda, podniesienie wideł, skan, owinięcie folią. Wózki jeżdżą alejami według przepisów ruchu w hali, ustępują sobie i stoją w kolejkach.

## Co robi gracz

### Tablet kierownika

Całe zarządzanie magazynem mieści się w tablecie (klawisz `T` albo przycisk „Tablet”). Otwarcie tabletu zwalnia czas do x1. Zakładki: Kompletacja, Wózki RT, Doki, Plac, Przyjęcia, Wysyłki, Biuro, Ludzie, Lokacja, Towar i Wyniki. Mapa prowadzi do tabletu: klik w aleję otwiera Kompletację z tą aleją, klik w dok otwiera Doki, klik w TIR-a otwiera Plac, a klik w gniazdo regału otwiera Lokację.

| Plac: kto czeka, kogo podstawić pod który dok | Kompletacja: aleje, praca i kompletatorzy |
| --- | --- |
| ![Zakładka Plac z TIR-ami na parkingu](docs/img/panel-plac.png) | ![Zakładka Kompletacja z alejami i kompletatorami](docs/img/panel-kompletacja.png) |

W Kompletacji widać przy każdej alei, ile palet można wziąć od razu, ile jeszcze dopłynie z wcześniejszych alej, ile to przystanków i ile pracy. Zaznaczasz aleje i przypisujesz je kompletatorowi. Karta kompletatora mówi, co robi, a gdy stoi, to dlaczego: brak alej, pełne P&D, palety dopiero dopłyną albo brak pracy. Wózki RT działają tak samo: aleje i rodzaj pracy (uzupełnianie półek, pełne palety na pole).

### Dzień według kontraktu

Klient zamawia w czterech stałych falach dziennie. Na przykład fala dzienna spływa o 22:00 poprzedniego dnia, a trasy wyjeżdżają między 10:00 a 13:00. Gra zaczyna się w poniedziałek o 6:00. Fala dzienna jest już skompletowana i stoi przy dokach, a o 6:00 spływa fala południowa. Sam decydujesz, kiedy ją puścić i kto ma ją kompletować, pilnując godzin wyjazdu (cut-off).

| Wysyłki: fale i trasy | Doki przyjęć i wysyłek |
| --- | --- |
| ![Zakładka Wysyłki z trasami](docs/img/panel-fale.png) | ![Zakładka Doki](docs/img/panel-doki.png) |

### Ludzie i zmiany

Magazyn pracuje na trzy zmiany: 6–14, 14–22 i 22–6. Przy zmianie zmiany ludzie kończą zadanie, odstawiają wózek i przekazują pracę następnej osobie. Ta zaczyna bez przydzielonego sektora.

- **Uprawnienia.** Każdy magazynier może jeździć paleciakiem (PT) i wózkiem kompletacyjnym (KP). Operator reach trucka może jeździć wszystkim. Biuro obsługuje dokumenty.
- **Wprawa.** Ludzie różnią się tempem na konkretnym wózku. Nowy pracownik zaczyna od 70% i dochodzi do swojego pułapu po kilku dniach pracy na danym stanowisku. Przerzucenie kompletatora na załadunek pomaga przy korku pod dokami, ale będzie tam wolniejszy.
- **Zatrudnianie.** Można zamówić ludzi z agencji na jedną zmianę albo zatrudnić kogoś z rynku pracy na stałe.

### Wynik dnia

Magazyn zarabia na umowie z klientem: za przyjętą i wydaną paletę, za składowanie i za skompletowany karton. Płaci za ludzi, leasing wózków, prąd i folię. Za spóźnione trasy i braki klient nalicza kary.

| Ludzie | Wyniki |
| --- | --- |
| ![Zakładka Ludzie](docs/img/panel-ludzie.png) | ![Zakładka Wyniki](docs/img/panel-wyniki.png) |

## Hala z bliska

Kompletacja w strefie szybkorotującej (A), bufor wysyłkowy (WB) i pola odkładcze wysyłek przy dokach WZ. Zielone kwadraty przy wjazdach do alej to stanowiska przekazania (P&D). Kolor i litera przy numerze doku mówią, na jakim etapie jest TIR pod rampą:

![Kompletacja i pola wysyłek](docs/img/zblizenie-kompletacja.png)

| Dok | Litera | Co się dzieje |
| --- | --- | --- |
| PZ | C | TIR czeka na rozładunek |
| PZ | R | rozładunek |
| PZ | K | kontrola palet |
| PZ | P | dokumenty PZ |
| WZ | W | TIR czeka, kompletacja trwa, nikt nie ładuje |
| WZ | Z | załadunek, kompletacja jeszcze trwa |
| WZ | G | wszystko skompletowane, nikt nie ładuje (trzeba dać paleciak) |
| WZ | Ł | wszystko skompletowane, trwa załadunek |
| WZ | D | dokumenty WZ (do zlecenia albo w biurze) |

Przyjęcia: ciężarówka pod dokiem i palety na buforze przyjęć:

![Doki przyjęć i bufor](docs/img/zblizenie-przyjecia.png)

## Magazyn startowy

| | |
| --- | --- |
| Hala | 199 × 140 m, 16 doków przyjęć i 24 doki wysyłek, bufor wysyłkowy, plac z parkingiem na 24 TIR-y |
| Regały | strefy A (szybkorotujące), B (standard) i C (chemia i aerozole); 6 poziomów, ok. 29 500 miejsc paletowych |
| Asortyment | ok. 3 000 produktów (SKU) z wymyślonymi markami, każdy z partią i datą ważności |
| Flota | 13 reach trucków, 6 paleciaków, 26 wózków kompletacyjnych (pod ruch ok. 2000 palet na dobę) |
| Ludzie | na każdej zmianie człowiek na każdy wózek i 3 osoby w biurze |

Magazyn, asortyment i zapas są losowane z liczby startowej (seed). Ten sam seed daje ten sam magazyn: `http://localhost:3002/?seed=123`.

Parametry w adresie:

- `?ruch=1` – czterokrotnie mniejszy ruch (ok. 500 palet na dobę) i mniejsza flota: 6 RT, 4 PT, 18 KP;
- `?obsada=domyslna` – mniej ludzi na zmianach, część wózków stoi bez kierowcy;
- `?debug` – wszystko prowadzi automat (do prób i szukania błędów).

## Sterowanie

- kółko myszy: przybliżanie i oddalanie
- przytrzymane kółko: przesuwanie mapy
- lewy klik: wózek (kamera jedzie za nim), aleja, dok, TIR albo gniazdo regału – otwiera właściwą zakładkę tabletu
- `T`: tablet, `Esc`: zamknięcie tabletu
- przyciski x1–x60 albo klawisze 1–5: tempo upływu czasu, spacja: pauza

## Uruchomienie

Potrzebny jest Node.js.

```
npm install
npm run dev     # gra pod http://localhost:3002
npm test        # testy symulacji (vitest)
npm run build   # wersja produkcyjna w dist/
```

## Jak to jest zbudowane

- **React + TypeScript + Vite.** Bez backendu, wszystko działa w przeglądarce.
- **Symulacja w Web Workerze** (`src/sim`) chodzi krokami w czasie gry, niezależnie od rysowania. Każdy proces magazynu to osobny podsystem w `src/sim/systems`, a WMS, czyli przydział lokacji, kompletacji i uzupełnień, siedzi w `src/sim/wms`.
- **Ruch wózków** (`src/sim/traffic`) działa jak blokady odcinków na kolei. Wózek rezerwuje kolejne fragmenty alei, więc dwa nie wjadą na ten sam odcinek.
- **Rysowanie hali** (`src/render`) na canvasie, z płynnym ruchem między krokami symulacji.
- **Dokumentacja:** zasady gry i decyzje w [`docs/DESIGN.md`](docs/DESIGN.md), architektura w [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Oba dokumenty są po polsku.
