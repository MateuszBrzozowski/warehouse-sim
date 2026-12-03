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
- **Kompletacja.** Kompletatorzy na wózkach kompletacyjnych (KP) zbierają kartony na mieszane palety dla sklepów. Każdemu przydzielasz podstrefę hali, w podstrefie mieści się najwyżej 4 kompletatorów. Paleta przechodzi przez podstrefy po kolei i między nimi czeka na stanowisku przekazania (P&D). Szybko schodzący towar sklepy zamawiają też pełnymi paletami: reach truck wiezie je z rezerwy prosto na pole.
- **Wysyłka.** Gotowe palety czekają na polach przy dokach wysyłkowych. Paleciak ładuje je na naczepę, biuro drukuje dokumenty WZ i trasa wyjeżdża.

Każda czynność zajmuje czas: jazda, podniesienie wideł, skan, owinięcie folią. Wózki jeżdżą alejami według przepisów ruchu w hali, ustępują sobie i stoją w kolejkach.

## Co robi gracz

### Dzień według kontraktu

Klient zamawia w czterech stałych falach dziennie. Na przykład fala dzienna spływa o 22:00 poprzedniego dnia, a trasy wyjeżdżają między 10:00 a 13:00. Gra zaczyna się w poniedziałek o 6:00. Fala dzienna jest już skompletowana i stoi przy dokach, a o 6:00 spływa fala południowa. Sam decydujesz, kiedy ją puścić i kto ma ją kompletować, pilnując godzin wyjazdu (cut-off).

| Fale i trasy | Podstrefy i kompletatorzy |
| --- | --- |
| ![Zakładka Wysyłki z falami tras](docs/img/panel-fale.png) | ![Zakładka Wózki KP z podstrefami](docs/img/panel-kompletacja.png) |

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

Kompletacja w strefie szybkorotującej (A) i pola odkładcze wysyłek przy dokach WZ. Kolor i litera przy numerze doku mówią, na jakim etapie jest TIR pod rampą:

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
| Hala | 178 × 140 m, 16 doków przyjęć i 24 doki wysyłek, plac z parkingiem na 24 TIR-y |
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
- lewy klik: zaznaczenie gniazda regału albo wózka
- przyciski x1–x60 albo klawisze 1–5: tempo upływu czasu
- klik w dok: okienko doku (kto stoi, bufor, kogo podstawić)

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
