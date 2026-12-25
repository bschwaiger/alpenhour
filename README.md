# Alpenhour

**Pick your hour to the mountains.** See when to drive from San Francisco to Donner Lake, Truckee, Lake Tahoe, Kirkwood or Bear Valley, with road conditions hour by hour, marked by color, shape and word.

- A departure planner for the next two days, for the drive up and the drive home
- A preview of your drive, or of conditions at any hour, and an outlook for the days after
- A map with forecast radar, chain control, CHP incidents and highway signs
- Slow stretches from measured traffic speeds
- An elevation profile colored by road conditions

## Run it

You need Python 3.9 or newer on macOS.

```bash
git clone https://github.com/bschwaiger/alpenhour
cd alpenhour
python3 run.py
```

The first run installs what it needs into the project folder. Each run downloads about 400 MB of public weather data, then opens the app in your browser. Run it again for fresh data.

With Claude Code, you can simply ask: "Set this up and run it."

## History

The publishing job saves one snapshot an hour of the ratings, chain controls, closures and measured speeds to the branch `history`, to check the ratings against what happened.

## Before you drive

Alpenhour is unofficial and is not affiliated with Caltrans, CHP or NOAA. Check [Caltrans QuickMap](https://quickmap.dot.ca.gov/) and obey posted signs.

## Data

Weather is derived from NOAA HRRR model data, with forecasts and alerts from the National Weather Service; Alpenhour is not a NOAA product. Road data comes from Caltrans (CWWP2 and PeMS) and CHP.

Routes and lake outline contain information from [OpenStreetMap](https://www.openstreetmap.org/copyright), © OpenStreetMap contributors, computed with OSRM. The file `app/data/geo.json` is available under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/).

Terrain: United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey; ETOPO1 courtesy of DOC/NOAA/NESDIS/NCEI; tiles by Mapzen through AWS Terrain Tiles ([full attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md)).

## License

The code is released under the MIT License, which does not cover the data: map, terrain and government data keep their own terms, listed above. There is no warranty, and road ratings are estimates.
