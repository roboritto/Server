This is basically a website version of the [movie database](https://github.com/roboritto/MovieDatabase). It uses tailscale to connect devices to the server. This service is similar to plex though you don’t necessarily need to have the file on the computer, though that’s possible too. You can visit https://roboritto.github.io/Server/ to see how the website function before downloading. Note that certain features won’t be available since it needs your tmdb api key or main.py to be running. 

you should obtain your tmdb api key before following this guide. 

How to setup the server:
1. go to tailscale.com and download the latest release then follow the instructions from the download page.
2. once you have tailscale setup and connected, copy the device’s ip address, you’ll need this later.
3. make sure you have installed python and added it to PATH and any coding software that you’re familiar with.
4. clone the repository.
5. install all required packages by running “pip install -r requirements.txt” in the terminal.
6. once the packages are done installing, copy .env.example and rename it to .env. inside the file you should place your tmdb_api_key and setup a password for your website in the api_token_key if you want, if not just leave it blank.
7. copy movie_database.csv and place it outside the root file. specify the path to the csv in .env.
8. copy hidden_movies.example.json and rename it hidden_movies.json.
9. you can start the server by typing “uvicorn main:app —host 100.x.x.x —port 8000” into the terminal.
10. try accessing the website by typing “http://100.x.x.x:8000/“ in your browser. you can change the 100.x.x.x to anything you want by changing your device’s name in tailscale.
11. Now you can delete or add any movie you like.
12. if you want to access the website from other devices like your phone makes sure you have tailscale installed and connected to the same account as the server. you can’t reach your website if your devices is not connected to tailscale.
13. don't delete any file if you want to be able to update. to get updates, run git pull in the terminal.

Optional Steps:  
Custom Movies  
14. if there is a movie that is not on the tmdb, you can add it by pressing the add button and typing in numbers >80000.  
15. you can fill in the movie info like the name, year, and more.

Website sharing  
16. if you are sharing this website with other people, just repeat step 10.  
17. you can also specify admin ip in .env. other ips would be treated as guest ips.  
18. these guest ips would be blocked from doing some actions like deleting movies. you can dictate what they can or cannot do in permissions.json.