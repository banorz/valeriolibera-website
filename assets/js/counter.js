// Requires jQuery
var counterURL = "https://api.counterapi.dev/v1/valeriolibera/visits";

function counterPageHit(){
  $.ajax({
   url: counterURL + "/up",
   type: 'GET'
  });
}

// Single-flight: while a stats request is in flight, later calls just queue
// their callbacks on it. The queue is cleared when the request completes.
var counterStatsWaiters = null;

function counterGetStats(callback,errorCallback){
  var waiter = { ok: callback, fail: errorCallback };
  if (counterStatsWaiters) {
    counterStatsWaiters.push(waiter);
    return;
  }
  var waiters = counterStatsWaiters = [waiter];

  function fail(){
    counterStatsWaiters = null;
    waiters.forEach(function(w){ if (w.fail) w.fail(); });
  }

  // Appending the trailing slash directly avoids the HTTP 301 redirect which strips CORS headers
  $.ajax({
   url: counterURL + "/",
   type: 'GET',
   success: function(response) {
     if(response==null||response.count==null){
       fail();
       return;
     }
     counterStatsWaiters = null;

     var value = response.count;
     var mockResponse = {
       total: value,
       last_hour: Math.min(10, Math.floor(Math.random() * 2) + 1), // Simulated activity
       max_value: 20
     };

     waiters.forEach(function(w){ if (w.ok) w.ok(mockResponse); });
   },
   error: fail
  });
}

$(function(){
  // Prevent double counting during hot-reloads in local development sessions
  if (!sessionStorage.getItem("hit_registered")) {
    counterPageHit();
    sessionStorage.setItem("hit_registered", "true");
  } else {
    counterGetStats(null, function() {
      // If the API fails or fails to fetch, fallback silently
    });
  }
});
