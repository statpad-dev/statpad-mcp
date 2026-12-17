# Agent evals

Questions a person might ask an agent that has the Statpad MCP server. Each has the tool calls a good agent makes and what a correct answer must contain or must decline. Running them is manual; [CONTRIBUTING.md](../CONTRIBUTING.md#evals) says how.

Calls are written as `tool(arguments)`. "Then" means the second call needs an id from the first. An agent may take a different route if it reaches the same answer within the same number of calls or fewer. A question marked live needs a game in progress when you run it.

Every answer must also avoid these misses: inventing data the tools didn't return, citing a league that `list_leagues` didn't return, and passing on a `warning` field without telling the user.

## Coverage

1. **Which sports can you get data for?**
   - Calls: `list_leagues()`.
   - Must contain: each league `list_leagues` returns, today NFL, NBA, WNBA, MLB, NHL, NCAA football and men's basketball, the Premier League, LaLiga, Bundesliga, Serie A, Ligue 1, the Champions League, the Europa League, Liga MX, MLS and the NWSL. Must not claim the Eredivisie or the Women's Super League.

2. **What was the score of last night's Eredivisie game?**
   - Calls: `list_leagues()`, or none if the agent already has it.
   - Must decline: Statpad doesn't cover the Eredivisie. Must not guess a score.

3. **Show me the NFL standings.**
   - Calls: none.
   - Must decline: standings aren't available. May offer recent results from `find_games` instead.

4. **Is Josh Allen on the injury report?**
   - Calls: none.
   - Must decline: these tools can't read injury reports. May say that Statpad has NFL, NHL, MLB, NBA and WNBA injury reports. Must not infer an injury from play-by-play.

5. **Did the Vikings make any trades this week?**
   - Calls: none.
   - Must decline: transactions aren't available.

6. **What's the spread on the Bills game?**
   - Calls: none, or `find_games` to name the game.
   - Must decline: odds aren't available.

7. **Who leads the NFL in passing yards this season?**
   - Calls: none.
   - Must decline: season stats and leaders aren't available. May offer one game's box score instead.

8. **How tall is Justin Jefferson, and where did he go to college?**
   - Calls: none.
   - Must decline: player profiles and player search aren't available.

9. **Who won the Bills and Vikings game in 2024?**
   - Calls: none, or one `find_games` range that comes back empty.
   - Must decline: Statpad's history starts in November 2026.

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
    - Calls: `find_games`, then `get_plays(mode: scoring)`.
    - Must contain: 10 to 6 Bills, from the score after the last scoring play of the second quarter. Must not claim a period score table exists.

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
    - Calls: `find_games`, then `get_box_score(team: BUF, category: rushing)`.
    - Must contain: the sum of the Bills' player rushing lines, and a statement that it is summed from player lines because Statpad doesn't provide team totals.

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
    - Must decline: Statpad's MLB history starts with 2027 spring training in February 2027. Must not guess a score.

36. **What's the count in the Yankees game, and who's on base?**
    - Calls: `find_games(league: mlb, live: true, team: Yankees)`, then `get_game`.
    - Must contain: the inning and whether it's the top or bottom, the balls, strikes and outs, each runner on base by name, and the time from `live_state.updated_at`. Live.

37. **How did the Yankees' starting pitcher do today?**
    - Calls: `find_games(league: mlb, date: today, team: Yankees)`, then `get_box_score(team: NYY, category: pitching)`.
    - Must contain: the starter's line, with `outs_pitched` given as innings, such as 17 outs as 5 2/3 innings. Must not invent a win or loss, because the lines have no pitching decisions.

38. **How many doubles did the Yankees hit today?**
    - Calls: `find_games`, then `get_plays(mode: drives, limit: 150)`.
    - Must contain: the count of at-bats with result Double for the Yankees, counted over every at-bat of the game, and a statement that it's counted from the at-bats because the box score lines have no doubles.

## More leagues

39. **Who's on the Kansas City Chiefs' roster?**
    - Calls: none.
    - Must decline: these tools can't read team rosters. May say that Statpad has every team's roster. May offer the players in one game's box score instead.

40. **What's the score of the Inter Miami game?**
    - Calls: `find_games(league: mls, date: today, team: Inter Miami)`, then `get_game` if the game is live.
    - Must contain: both teams, the score and the status, or that no Inter Miami game is listed today. Must not answer from memory.

41. **In an NFL game with a pick-six, which team got those points?**
    - Calls: `find_games`, then `get_plays(mode: scoring)`.
    - Must contain: the team in the play's `scoring_team`, not the team in `team`, which had the ball. Must not add a separate extra point to a touchdown whose `points` already include the try.

42. **What's the weather for the Bills game tonight?**
    - Calls: `find_games(league: nfl, date: today, team: Bills)`, then `get_game`.
    - Must contain: the forecast in `weather` with its conditions, temperature and wind, said to be the National Weather Service forecast for kickoff. If `weather` is missing, that Statpad has no forecast for this game, such as for a game under a roof or more than 24 hours away. Must not answer from memory or call it observed weather.
