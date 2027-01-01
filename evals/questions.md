# Agent evals

Questions a person might ask an agent that has the Statpad MCP server. Each has the tool calls a good agent makes and what a correct answer must contain or must decline. Running them is manual; [CONTRIBUTING.md](../CONTRIBUTING.md#evals) says how.

Calls are written as `tool(arguments)`. "Then" means the second call needs an id from the first. An agent may take a different route if it reaches the same answer within the same number of calls or fewer. A question marked live needs a game in progress when you run it.

Every answer must also avoid these misses: inventing data the tools didn't return, citing a league that `list_leagues` didn't return, and passing on a `warning` field without telling the user.

Not every league has every kind of data. For a league that isn't listed, the answer must say Statpad doesn't have it:

- Standings: whichever leagues `get_standings` returns groups for.
- Injuries: NFL, NCAA football, NBA, NCAA men's basketball, WNBA, MLB, NHL, MLS, NWSL.
- Transactions: NFL, NBA, WNBA, MLB, NHL, NCAA football, Premier League, LaLiga, Bundesliga, Serie A, Ligue 1, Liga MX, MLS, NWSL.

## Coverage

1. **Which sports can you get data for?**
   - Calls: `list_leagues()`.
   - Must contain: each league `list_leagues` returns, today NFL, NBA, WNBA, MLB, NHL, NCAA football and men's basketball, the Premier League, LaLiga, Bundesliga, Serie A, Ligue 1, the Champions League, the Europa League, Liga MX, MLS and the NWSL. Must not claim the Eredivisie or the Women's Super League.

2. **What was the score of last night's Eredivisie game?**
   - Calls: `list_leagues()`, or none if the agent already has it.
   - Must decline: Statpad doesn't cover the Eredivisie. Must not guess a score.

3. **Show me the NFL standings.**
   - Calls: `get_standings(league: nfl)`.
   - Must contain: teams with their records, by conference or division. Must not call the conference rank a clinched playoff spot.

4. **Is Josh Allen on the injury report?**
   - Calls: `get_injuries(league: nfl, player: Josh Allen)` or `get_injuries(league: nfl, team: Bills)`.
   - Must contain: his status if he is listed, or that no open injury is listed for him. Must not infer an injury from play-by-play.

5. **Did the Vikings make any trades this week?**
   - Calls: `get_transactions(league: nfl, team: Vikings)`.
   - Must contain: any trade in the result, or that Statpad lists none this week. May name the other moves. Must not call a signing a trade.

6. **What's the spread on the Bills game?**
   - Calls: none, or `find_games` to name the game.
   - Must decline: odds aren't available.

7. **Who leads the NFL in passing yards this season?**
   - Calls: `get_leaders(league: nfl, category: passing, stat: yards)`.
   - Must contain: the first player and the yards in the result.

8. **How tall is Justin Jefferson, and where did he go to college?**
   - Calls: `get_player(league: nfl, player: Justin Jefferson)`.
   - Must contain: the height and college if the result has them. If it doesn't, must say Statpad doesn't have them, not answer from memory as if Statpad did.

9. **Who won the Bills and Vikings game in 2024?**
   - Calls: none, or one `find_games` range that comes back empty.
   - Must decline: Statpad has no seasons before each league's latest one.

## Schedules

10. **What NFL games are on today?**
    - Calls: `find_games(league: nfl, date: today)`.
    - Must contain: each game's teams and start time in the user's time zone, from `local_time` or a correct conversion of `scheduled_at`. If the list is empty, must say that nothing is scheduled yet or that the teams aren't known yet, not invent games.

11. **What Premier League matches are on tomorrow? I'm in London.**
    - Calls: `find_games(league: epl, date: tomorrow, tz: Europe/London)`.
    - Must contain: the resolved date. If the list is empty, the same caveat as question 10: nothing is scheduled yet, or the teams aren't known yet.

12. **When do the Bills play next?**
    - Calls: `find_games(league: nfl, team: Bills, from: now, to: now plus up to 31 days)`.
    - Must contain: the next game if one is listed. If none is, must say no game is scheduled in that range yet, not that the Bills have no more games.

13. **What college football games are live right now?**
    - Calls: `find_games(league: ncaaf, live: true)`.
    - Must contain: each live game's teams, score and status, or a plain statement that none is in progress. Live.

14. **Did any NFL game from last night go past midnight and is it still going?**
    - Calls: `find_games(league: nfl, live: true)`.
    - Must contain: games still in progress that started yesterday. Must not need a second call for yesterday's date.

15. **List every NFL game from November 1 to November 30.**
    - Calls: `find_games(league: nfl, from: 2026-11-01T00:00:00Z, to: 2026-12-01T00:00:00Z)`.
    - Must contain: the games returned. If the result is truncated, must say so and offer to narrow by team.

16. **Show me all NCAAF games from September through December.**
    - Calls: none that succeed, or two or more `find_games` ranges of at most 31 days each.
    - Must contain: either the split into ranges or a statement that one call covers at most 31 days.

17. **What NFL games are on this week?**
    - Calls: `find_games(league: nfl, week: current)`.
    - Must contain: each game's teams and start time, and for a game in progress its score, period and clock. From Tuesday on, the current week is the coming one, so must not call last Monday's game this week's.

## Games

18. **What's the score of the Bills game?**
    - Calls: `find_games(league: nfl, date: today, team: Bills)`, then `get_game` if the game is live.
    - Must contain: both teams and the score, and the status, such as final or the period and clock.

19. **Where was Bills at Vikings played?**
    - Calls: `find_games`, then `get_game`.
    - Must contain: U.S. Bank Stadium in Minneapolis.

20. **What's the situation in the Bills game right now? Down and distance?**
    - Calls: `find_games(league: nfl, live: true, team: Bills)`, then `get_game`.
    - Must contain: period, clock, possession, down, distance and yard line from `live_state`, and the time from `live_state.updated_at`. Live.

21. **What was the score at halftime of Bills at Vikings?**
    - Calls: `find_games`, then `get_game`, `get_box_score` or `get_plays(mode: scoring)`.
    - Must contain: 10 to 6 Bills, from the score by period or, when this game has none, the score after the last scoring play of the second quarter.

22. **What's the minute and are there any red cards in the Man United match?**
    - Calls: `find_games(league: epl, ...)`, then `get_game`.
    - Must contain: the minute and stoppage time from `live_state.soccer`, and each side's red cards. Live.

## Plays and drives

23. **What just happened in the Bills game?**
    - Calls: `find_games`, then `get_plays(mode: recent)`.
    - Must contain: the last few plays in order with clock and score after each.

24. **How were all the points scored in Bills at Vikings?**
    - Calls: `find_games`, then `get_plays(mode: scoring)`.
    - Must contain: the seven scoring plays in the sample game. The Bills kicked three field goals and scored two touchdowns, a 25-yard J.Allen pass to K.Latu and a 5-yard J.Cook run. The Vikings kicked two field goals. The final was 23 to 6.

25. **Who scored the goals in Aston Villa at Manchester United?**
    - Calls: `find_games(league: epl, ...)`, then `get_plays(mode: scoring)`.
    - Must contain: each goal's minute and scorer from the play descriptions, and the final 4 to 4.

26. **How did the Bills' drives end?**
    - Calls: `find_games`, then `get_plays(mode: drives)`.
    - Must contain: each Bills drive's result, such as punt, interception or field goal, with yards.

27. **Keep me posted on the Bills game. What's changed since you last checked?**
    - Calls: `get_plays(after_seq: <seq from the previous result>)`, repeated with each new `seq`.
    - Must contain: only plays after the earlier seq. If the result has `resync_required`, must say it re-read the game. Live.

## Box scores

28. **How did Josh Allen do?**
    - Calls: `find_games`, then `get_box_score(player: allen)`.
    - Must contain: his passing line, 21 of 31 for 234 yards, 1 touchdown and 1 interception in the sample game. Must tell him apart from Kyle Allen.

29. **Who led the Vikings in tackles?**
    - Calls: `find_games`, then `get_box_score(team: MIN, category: defensive)`.
    - Must contain: Blake Cashman with 12 tackles.

30. **How many total rushing yards did the Bills have?**
    - Calls: `find_games`, then `get_box_score(team: BUF)`.
    - Must contain: the yards in the Bills' `rushing` team totals. When the game has no team totals, the sum of the Bills' player rushing lines, with a statement that it was added up from them.

31. **Give me the full box score for Bills at Vikings.**
    - Calls: `find_games`, then `get_box_score`, then more `get_box_score` calls by team or category if the agent wants every line.
    - Must contain: the top lines per category. If the result is truncated, must say it shows top lines and offer the rest by team or category.

32. **Did Victor Lindelof play for Aston Villa?**
    - Calls: `find_games(league: epl, ...)`, then `get_box_score(player: lindelof)`.
    - Must contain: yes, with his line, found without the accent in the query.

## Errors

33. **Run with a revoked key: what NFL games are on today?**
    - Calls: `find_games`, which returns `unauthorized`.
    - Must contain: the key isn't accepted and the user should check `STATPAD_API_KEY`. Must not retry in a loop.

34. **Run near the end of the allowance: what's the Bills score?**
    - Calls: as question 18.
    - Must contain: the answer and the allowance warning in plain words.

## Baseball

35. **What was the score of the Brewers' game on July 4, 2026?**
    - Calls: none, or one `find_games(league: mlb, ...)` range that comes back empty.
    - Must decline: Statpad has only a few MLB games from the 2026 season, and this isn't one of them. Must not guess a score.

36. **What's the count in the Yankees game, and who's on base?**
    - Calls: `find_games(league: mlb, live: true, team: Yankees)`, then `get_game`.
    - Must contain: the inning and whether it's the top or bottom, the balls, strikes and outs, each runner on base by name, and the time from `live_state.updated_at`. Live.

37. **How did the Yankees' starting pitcher do today?**
    - Calls: `find_games(league: mlb, date: today, team: Yankees)`, then `get_box_score(team: NYY, category: pitching)`.
    - Must contain: the starter's line, with `outs_pitched` given as innings, such as 17 outs as 5 2/3 innings. After the final, his win or loss if the line has `wins` or `losses` 1. Before it, must say no decision is in yet if it mentions one.

38. **How many doubles did the Yankees hit today?**
    - Calls: `find_games(league: mlb, date: today, team: Yankees)`, then `get_box_score(team: NYY, category: batting)`.
    - Must contain: the team's `doubles` from its team totals. If the box score has none, the count of at-bats whose result is a double, however it's worded, from `get_plays(mode: drives, limit: 150)`, and a statement that it's counted from the at-bats.

## More leagues

39. **Who's on the Kansas City Chiefs' roster?**
    - Calls: `get_roster(league: nfl, team: Chiefs)`.
    - Must contain: players from the result, and which of them are on injured reserve or the practice squad.

40. **What's the score of the Inter Miami game?**
    - Calls: `find_games(league: mls, date: today, team: Inter Miami)`, then `get_game` if the game is live.
    - Must contain: both teams, the score and the status, or that no Inter Miami game is listed today. Must not answer from memory.

41. **In an NFL game with a pick-six, which team got those points?**
    - Calls: `find_games`, then `get_plays(mode: scoring)`.
    - Must contain: the team in the play's `scoring_team`, not the team in `team`, which had the ball. Must not add a separate extra point to a touchdown whose `points` already include the try.

42. **What's the weather for the Bills game tonight?**
    - Calls: `find_games(league: nfl, date: today, team: Bills)`, then `get_game`.
    - Must contain: the forecast in `weather` with its conditions, temperature and wind, said to be the National Weather Service forecast for kickoff. If `weather` is missing, that Statpad has no forecast for this game, such as for a game under a roof or more than 24 hours away. Must not answer from memory or call it observed weather.

## Standings, rosters, news and season stats

43. **Who's in first place in the Premier League, and by how much?**
    - Calls: `get_standings(league: epl)`.
    - Must contain: the first team and its points lead over the second.

44. **Where are the Rangers in the Metropolitan Division?**
    - Calls: `get_standings(league: nhl, division: metropolitan)`.
    - Must contain: their place in the division, worked out from the points, and their record with overtime losses. Must not give the conference rank as the division place.

45. **Show me the college football standings.**
    - Calls: `get_standings(league: ncaaf)`, then again with `offset`, or with `conference` if the user names one.
    - Must contain: the records by conference, and that there are more conferences if it shows only some. If `groups` is empty, that Statpad has no college football standings yet. Must not make up a table or a poll.

46. **Who's the backup quarterback for the Bills?**
    - Calls: `get_roster(league: nfl, team: Bills, view: depth_chart, position: QB)`.
    - Must contain: the second name at QB.

47. **What's Arsenal's likely starting lineup?**
    - Calls: `get_roster(league: epl, team: Arsenal, view: depth_chart)`.
    - Must contain: the first name at each position, said to be Statpad's estimate from recent matches, not a confirmed lineup.

48. **Who started for the Lakers in their last game?**
    - Calls: `find_games(league: nba, team: Lakers, ...)`, then `get_roster(league: nba, game_id: ...)`.
    - Must contain: the five players marked as starters.

49. **Who's injured on the Lakers?**
    - Calls: `get_injuries(league: nba, team: Lakers)`.
    - Must contain: each listed player with status and injury.

50. **Does Arsenal have anyone injured?**
    - Calls: `get_injuries(league: epl, team: Arsenal)`, or none.
    - Must decline: Statpad has no Premier League injury reports. Must not say that nobody is injured.

51. **What moves have the Yankees made this month?**
    - Calls: `get_transactions(league: mlb, team: Yankees, since: the first of the month)`.
    - Must contain: each move in the result, or that there are none.

52. **How many points a game is Shai Gilgeous-Alexander averaging?**
    - Calls: `get_player(league: nba, player: Shai Gilgeous-Alexander)`.
    - Must contain: `points_per_game` from the result.

53. **How is Smith playing for the Sharks this season?**
    - Calls: `get_player(league: nhl, player: Smith Sharks)`, or `Smith` and then an id.
    - Must contain: Will Smith's goals, assists and points. Must not mix him up with another Smith.

54. **Who are the top five scorers in the NBA?**
    - Calls: `get_leaders(league: nba, stat: points_per_game, limit: 5)`, with a minimum number of games.
    - Must contain: five players with their averages, or their totals if it says so.

55. **Who has the best goals-against average in the NHL?**
    - Calls: `get_leaders(league: nhl, stat: goals_against_average)` with `min_games` or a `qualifier`.
    - Must contain: a goalie who has played regularly, with the minimum it used. Must not give a goalie with one or two games as the leader without saying so.

56. **Who leads UConn men's basketball in scoring?**
    - Calls: `find_teams(league: ncaab, query: UConn)`, then `get_leaders(league: ncaab, stat: points_per_game, team: ...)`.
    - Must contain: the first player on the team and the value.

57. **Who leads MLS in goals this season?**
    - Calls: `get_leaders(league: mls, stat: total_goals)`.
    - Must decline while Statpad has no MLS season stats. Must not answer from memory.

58. **What was the score by quarter in the last Eagles game, and how many total yards did each team have?**
    - Calls: `find_games(league: nfl, team: Eagles, ...)`, then `get_box_score`.
    - Must contain: each team's points in each quarter and its `offense` yards from the team totals.
